/*
 * NT 5.1 (Windows XP SP1) WOW16 SOUND.DRV PC speaker voice queue,
 * pitch/PIT divisor, PPI port 0x61, and error/mode helpers ported to
 * freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/drivers/sound/sound.asm:
 *       SOUND16, WEP, and WOW16Call thunks for OPENSOUND, CLOSESOUND,
 *       SETVOICEQUEUESIZE, SETVOICENOTE, SETVOICEACCENT, SETVOICEENVELOPE,
 *       SETSOUNDNOISE, SETVOICESOUND, STARTSOUND, STOPSOUND, WAITSOUNDSTATE,
 *       SYNCALLVOICES, COUNTVOICENOTES, GETTHRESHOLDEVENT, GETTHRESHOLDSTATUS,
 *       SETVOICETHRESHOLD, DOBEEP, MYOPENSOUND.
 *   - base/mvdm/wow16/drivers/sound/sound.def:
 *       EXPORTS ordinals @1..@18 and WEP.
 *   - base/mvdm/wow16/drivers/sound/sound.rcv:
 *       VER_FILESUBTYPE VFT2_DRV_SOUND, VER_ORIGINALFILENAME_STR "SOUND.DRV".
 *   - base/mvdm/inc/wowsnd.h:
 *       FUN_OPENSOUND (1) .. FUN_MYOPENSOUND (18), FUN_SOUND_WEP (0).
 *   - base/mvdm/wow16/inc/windows.h:
 *       SetSoundNoise() sources: S_PERIOD512 (0) .. S_WHITEVOICE (7).
 *       WaitSoundState() constants: S_QUEUEEMPTY (0), S_THRESHOLD (1),
 *       S_ALLTHRESHOLD (2).
 *       Accent modes: S_NORMAL (0), S_LEGATO (1), S_STACCATO (2).
 *       Error return values: S_SERDVNA (-1) .. S_SERDST (-16).
 *
 * Zero imports, static state only, no memcpy/memset, no 64-bit math.
 * Exported scalar parameters use uint8_t/uint32_t to avoid signext i8 ABI bugs.
 * Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- 8254 PIT & PPI Port 0x61 PC speaker constants ---- */

#define SOUND16_PIT_CLOCK_HZ        1193182U
#define SOUND16_PIT_DATA_CH2_PORT   0x42U
#define SOUND16_PIT_CMD_PORT        0x43U
#define SOUND16_PIT_CH2_CTRL        0xB6U /* ch2, lobyte/hibyte, mode 3, binary */
#define SOUND16_PPI_PORT_B          0x61U
#define SOUND16_PPI_SPEAKER_GATE    0x01U /* bit 0: Timer 2 gate */
#define SOUND16_PPI_SPEAKER_DATA    0x02U /* bit 1: speaker data enable */
#define SOUND16_PPI_SPEAKER_MASK    0x03U

/* ---- WOW16 SOUND.DRV API IDs (base/mvdm/inc/wowsnd.h) ---- */

#define FUN_SOUND_WEP               0U
#define FUN_OPENSOUND               1U
#define FUN_CLOSESOUND              2U
#define FUN_SETVOICEQUEUESIZE       3U
#define FUN_SETVOICENOTE            4U
#define FUN_SETVOICEACCENT          5U
#define FUN_SETVOICEENVELOPE        6U
#define FUN_SETSOUNDNOISE           7U
#define FUN_SETVOICESOUND           8U
#define FUN_STARTSOUND              9U
#define FUN_STOPSOUND               10U
#define FUN_WAITSOUNDSTATE          11U
#define FUN_SYNCALLVOICES           12U
#define FUN_COUNTVOICENOTES         13U
#define FUN_GETTHRESHOLDEVENT       14U
#define FUN_GETTHRESHOLDSTATUS      15U
#define FUN_SETVOICETHRESHOLD       16U
#define FUN_DOBEEP                  17U
#define FUN_MYOPENSOUND             18U

/* ---- SetSoundNoise() sources (base/mvdm/wow16/inc/windows.h) ---- */

#define S_PERIOD512                 0U
#define S_PERIOD1024                1U
#define S_PERIOD2048                2U
#define S_PERIODVOICE               3U
#define S_WHITE512                  4U
#define S_WHITE1024                 5U
#define S_WHITE2048                 6U
#define S_WHITEVOICE                7U

/* ---- WaitSoundState() constants (base/mvdm/wow16/inc/windows.h) ---- */

#define S_QUEUEEMPTY                0
#define S_THRESHOLD                 1
#define S_ALLTHRESHOLD              2

/* ---- Accent modes (base/mvdm/wow16/inc/windows.h) ---- */

#define S_NORMAL                    0U
#define S_LEGATO                    1U
#define S_STACCATO                  2U

/* ---- Error return values (base/mvdm/wow16/inc/windows.h) ---- */

#define S_SERDVNA                   (-1)
#define S_SEROFM                    (-2)
#define S_SERMACT                   (-3)
#define S_SERQFUL                   (-4)
#define S_SERBDNT                   (-5)
#define S_SERDLN                    (-6)
#define S_SERDCC                    (-7)
#define S_SERDTP                    (-8)
#define S_SERDVL                    (-9)
#define S_SERDMD                    (-10)
#define S_SERDSH                    (-11)
#define S_SERDPT                    (-12)
#define S_SERDFQ                    (-13)
#define S_SERDDR                    (-14)
#define S_SERDSR                    (-15)
#define S_SERDST                    (-16)

/* ---- Limits ---- */

#define SOUND16_MAX_NOTE            84U
#define SOUND16_MIN_FREQ_HZ         19U
#define SOUND16_MAX_FREQ_HZ         32767U
#define SOUND16_MAX_PIT_DIVISOR     65535U
#define SOUND16_MAX_VOICES          8U
#define SOUND16_MAX_QUEUE_SIZE      32U
#define SOUND16_MIN_TEMPO           32U
#define SOUND16_DEFAULT_TEMPO       120U
#define SOUND16_MAX_TEMPO           255U
#define SOUND16_DEFAULT_VOLUME      255U
#define SOUND16_MAX_ENVELOPE_SHAPE  3U
#define SOUND16_MIN_DURATION_MS     1U
#define SOUND16_MAX_DURATION_MS     65535U

/*
 * 12-TET integer frequency table in Hz for Win16 note values 0..84.
 * Index 0 is rest (0 Hz).
 * Octaves 1..7: C1 (33 Hz) through B7 (3951 Hz), A4 (440 Hz) at index 46.
 */
static const uint16_t k_note_freq_hz[SOUND16_MAX_NOTE + 1U] = {
    0U,
    /* Octave 1: C1..B1 */
    33U,   35U,   37U,   39U,   41U,   44U,   46U,   49U,   52U,   55U,   58U,   62U,
    /* Octave 2: C2..B2 */
    65U,   69U,   73U,   78U,   82U,   87U,   92U,   98U,   104U,  110U,  117U,  123U,
    /* Octave 3: C3..B3 */
    131U,  139U,  147U,  156U,  165U,  175U,  185U,  196U,  208U,  220U,  233U,  247U,
    /* Octave 4: C4..B4 (A4 = 440 Hz at note 46) */
    262U,  277U,  294U,  311U,  330U,  349U,  370U,  392U,  415U,  440U,  466U,  494U,
    /* Octave 5: C5..B5 */
    523U,  554U,  587U,  622U,  659U,  698U,  740U,  784U,  831U,  880U,  932U,  988U,
    /* Octave 6: C6..B6 */
    1047U, 1109U, 1175U, 1245U, 1319U, 1397U, 1480U, 1568U, 1661U, 1760U, 1865U, 1976U,
    /* Octave 7: C7..B7 */
    2093U, 2217U, 2349U, 2489U, 2637U, 2794U, 2960U, 3136U, 3322U, 3520U, 3729U, 3951U
};

/* ---- Static voice queue state (no heap, no large stack buffers) ---- */

typedef struct {
    uint16_t freq_hz;
    uint16_t duration_ms;
    uint16_t divisor;
    uint8_t  note;
    uint8_t  accent_mode;
} sound16_entry_t;

typedef struct {
    sound16_entry_t queue[SOUND16_MAX_QUEUE_SIZE];
    uint32_t capacity;
    uint32_t head;
    uint32_t tail;
    uint32_t count;
    uint32_t threshold;
    uint32_t tempo;
    uint32_t volume;
    uint32_t accent_mode;
    uint32_t staccato;
    uint32_t envelope_shape;
    uint32_t envelope_repeat;
    uint32_t active_remaining_ms;
    uint16_t active_divisor;
    uint8_t  active_note;
    uint8_t  threshold_tripped;
} sound16_voice_t;

static sound16_voice_t g_voices[SOUND16_MAX_VOICES];
static uint32_t g_open;
static uint32_t g_playing;
static uint32_t g_noise_source;
static uint32_t g_noise_duration;
static uint32_t g_port61;
static uint32_t g_current_divisor;
static int32_t  g_last_error;

static uint32_t g_last_pop_note;
static uint32_t g_last_pop_freq;
static uint32_t g_last_pop_duration;
static uint32_t g_last_pop_divisor;

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0U; i < n; i++) {
        dst[i] = 0U;
    }
}

static uint32_t voice_index_ok(uint32_t voice) {
    return (voice >= 1U && voice <= SOUND16_MAX_VOICES) ? 1U : 0U;
}

static void init_voice(uint32_t idx) {
    zero_bytes((uint8_t *)&g_voices[idx], (uint32_t)sizeof(sound16_voice_t));
    g_voices[idx].capacity = SOUND16_MAX_QUEUE_SIZE;
    g_voices[idx].tempo = SOUND16_DEFAULT_TEMPO;
    g_voices[idx].volume = SOUND16_DEFAULT_VOLUME;
    g_voices[idx].accent_mode = S_NORMAL;
}

static uint32_t compute_note_duration_ms(uint32_t tempo, uint32_t length, uint32_t cdots) {
    /*
     * Whole note duration in ms at BPM tempo (quarter note = 60000 / tempo):
     *   whole_ms = 240000 / tempo
     *   base_ms  = whole_ms / length
     * Each augmentation dot adds half of the previous term.
     */
    uint32_t t = (tempo >= SOUND16_MIN_TEMPO && tempo <= SOUND16_MAX_TEMPO)
        ? tempo : SOUND16_DEFAULT_TEMPO;
    uint32_t len = (length >= 1U && length <= 64U) ? length : 4U;
    uint32_t base = (240000U / t) / len;
    uint32_t total = base;
    uint32_t add = base >> 1U;
    uint32_t i;

    for (i = 0U; i < cdots && i < 4U; i++) {
        total += add;
        add >>= 1U;
    }
    if (total < SOUND16_MIN_DURATION_MS) {
        total = SOUND16_MIN_DURATION_MS;
    }
    if (total > SOUND16_MAX_DURATION_MS) {
        total = SOUND16_MAX_DURATION_MS;
    }
    return total;
}

static uint32_t push_entry_internal(
    uint32_t idx,
    uint32_t note,
    uint32_t freq_hz,
    uint32_t duration_ms,
    uint32_t divisor
) {
    sound16_voice_t *v = &g_voices[idx];
    uint32_t slot;

    if (v->count >= v->capacity) {
        g_last_error = S_SERQFUL;
        return 0U;
    }

    slot = v->tail;
    v->queue[slot].freq_hz = (uint16_t)freq_hz;
    v->queue[slot].duration_ms = (uint16_t)duration_ms;
    v->queue[slot].divisor = (uint16_t)divisor;
    v->queue[slot].note = (uint8_t)note;
    v->queue[slot].accent_mode = (uint8_t)v->accent_mode;

    v->tail = slot + 1U;
    if (v->tail >= SOUND16_MAX_QUEUE_SIZE) {
        v->tail = 0U;
    }
    v->count++;
    if (v->threshold > 0U && v->count >= v->threshold) {
        v->threshold_tripped = 0U;
    }
    return 1U;
}

static void clear_voice_queue_internal(uint32_t idx) {
    sound16_voice_t *v = &g_voices[idx];
    zero_bytes((uint8_t *)v->queue, (uint32_t)sizeof(v->queue));
    v->head = 0U;
    v->tail = 0U;
    v->count = 0U;
    v->active_remaining_ms = 0U;
    v->active_divisor = 0U;
    v->active_note = 0U;
    v->threshold_tripped = (v->threshold > 0U) ? 1U : 0U;
}

/* ---- 1. Pitch (note 0..84) / frequency Hz <-> 8254 PIT divisor helpers ---- */

WASM_EXPORT uint32_t sound16_get_pit_clock_hz(void) {
    return SOUND16_PIT_CLOCK_HZ;
}

WASM_EXPORT uint32_t sound16_note_to_freq(uint32_t note) {
    if (note > SOUND16_MAX_NOTE) {
        return 0U;
    }
    return (uint32_t)k_note_freq_hz[note];
}

WASM_EXPORT uint32_t sound16_freq_to_pit_divisor(uint32_t freq_hz) {
    uint32_t div;
    if (freq_hz == 0U) {
        return 0U;
    }
    if (freq_hz < SOUND16_MIN_FREQ_HZ) {
        return SOUND16_MAX_PIT_DIVISOR;
    }
    div = SOUND16_PIT_CLOCK_HZ / freq_hz;
    if (div == 0U) {
        return 1U;
    }
    if (div > SOUND16_MAX_PIT_DIVISOR) {
        return SOUND16_MAX_PIT_DIVISOR;
    }
    return div;
}

WASM_EXPORT uint32_t sound16_pit_divisor_to_freq(uint32_t divisor) {
    if (divisor == 0U) {
        return 0U;
    }
    return SOUND16_PIT_CLOCK_HZ / divisor;
}

WASM_EXPORT uint32_t sound16_note_to_pit_divisor(uint32_t note) {
    uint32_t freq = sound16_note_to_freq(note);
    return sound16_freq_to_pit_divisor(freq);
}

WASM_EXPORT uint32_t sound16_freq_to_note(uint32_t freq_hz) {
    uint32_t i;
    uint32_t best_note = 0U;
    uint32_t best_diff = 0xFFFFFFFFU;

    if (freq_hz == 0U) {
        return 0U;
    }
    for (i = 1U; i <= SOUND16_MAX_NOTE; i++) {
        uint32_t f = (uint32_t)k_note_freq_hz[i];
        uint32_t diff = (freq_hz >= f) ? (freq_hz - f) : (f - freq_hz);
        if (diff < best_diff) {
            best_diff = diff;
            best_note = i;
        }
    }
    return best_note;
}

/* ---- 2. 8254 Timer 2 control byte (0xB6) & PPI Port 0x61 helpers ---- */

WASM_EXPORT uint32_t sound16_pit_ctrl_byte(void) {
    return SOUND16_PIT_CH2_CTRL;
}

WASM_EXPORT uint32_t sound16_is_valid_pit_ctrl(uint32_t ctrl) {
    /*
     * Timer 2 square-wave generator for PC speaker:
     *   bits 7..6 = 10 (channel 2)
     *   bits 5..4 = 11 (access mode lobyte/hibyte)
     *   bits 3..1 = 011 (mode 3 square wave)
     *   bit  0    = 0 (16-bit binary)
     */
    return ((ctrl & 0xFFU) == SOUND16_PIT_CH2_CTRL) ? 1U : 0U;
}

WASM_EXPORT uint32_t sound16_pit_divisor_lo(uint32_t divisor) {
    return divisor & 0xFFU;
}

WASM_EXPORT uint32_t sound16_pit_divisor_hi(uint32_t divisor) {
    return (divisor >> 8U) & 0xFFU;
}

WASM_EXPORT uint32_t sound16_pit_make_divisor(uint32_t lo, uint32_t hi) {
    return (lo & 0xFFU) | ((hi & 0xFFU) << 8U);
}

WASM_EXPORT uint32_t sound16_ppi_speaker_enable(uint32_t port61) {
    return (port61 & 0xFFU) | SOUND16_PPI_SPEAKER_MASK;
}

WASM_EXPORT uint32_t sound16_ppi_speaker_disable(uint32_t port61) {
    return (port61 & 0xFFU) & ~SOUND16_PPI_SPEAKER_MASK;
}

WASM_EXPORT uint32_t sound16_ppi_speaker_set(uint32_t port61, uint8_t gate_on, uint8_t data_on) {
    uint32_t val = (port61 & 0xFFU) & ~SOUND16_PPI_SPEAKER_MASK;
    if (gate_on != 0U) {
        val |= SOUND16_PPI_SPEAKER_GATE;
    }
    if (data_on != 0U) {
        val |= SOUND16_PPI_SPEAKER_DATA;
    }
    return val;
}

WASM_EXPORT uint32_t sound16_ppi_speaker_is_enabled(uint32_t port61) {
    return ((port61 & SOUND16_PPI_SPEAKER_MASK) == SOUND16_PPI_SPEAKER_MASK) ? 1U : 0U;
}

/* ---- 3. Playback mode, noise source, wait state & error validators ---- */

WASM_EXPORT uint32_t sound16_is_valid_mode(uint32_t mode) {
    return (mode <= S_STACCATO) ? 1U : 0U;
}

WASM_EXPORT uint32_t sound16_is_valid_noise_source(uint32_t source) {
    return (source <= S_WHITEVOICE) ? 1U : 0U;
}

WASM_EXPORT uint32_t sound16_noise_is_white(uint32_t source) {
    return (source >= S_WHITE512 && source <= S_WHITEVOICE) ? 1U : 0U;
}

WASM_EXPORT uint32_t sound16_noise_period_divisor(uint32_t source) {
    switch (source) {
        case S_PERIOD512:
        case S_WHITE512:
            return 512U;
        case S_PERIOD1024:
        case S_WHITE1024:
            return 1024U;
        case S_PERIOD2048:
        case S_WHITE2048:
            return 2048U;
        default:
            return 0U;
    }
}

WASM_EXPORT uint32_t sound16_is_valid_wait_state(uint32_t state) {
    return (state <= (uint32_t)S_ALLTHRESHOLD) ? 1U : 0U;
}

WASM_EXPORT uint32_t sound16_is_valid_error(int32_t code) {
    return (code >= S_SERDST && code <= S_SERDVNA) ? 1U : 0U;
}

WASM_EXPORT int32_t sound16_error_code_by_index(uint32_t index) {
    if (index >= 1U && index <= 16U) {
        return -(int32_t)index;
    }
    return 0;
}

WASM_EXPORT uint32_t sound16_is_valid_voice(uint32_t voice) {
    return voice_index_ok(voice);
}

WASM_EXPORT uint32_t sound16_is_valid_note(uint32_t note) {
    return (note <= SOUND16_MAX_NOTE) ? 1U : 0U;
}

WASM_EXPORT uint32_t sound16_is_valid_tempo(uint32_t tempo) {
    return (tempo >= SOUND16_MIN_TEMPO && tempo <= SOUND16_MAX_TEMPO) ? 1U : 0U;
}

WASM_EXPORT uint32_t sound16_get_api_id(uint32_t ordinal) {
    if (ordinal <= FUN_MYOPENSOUND) {
        return ordinal;
    }
    return 0xFFFFFFFFU;
}

/* ---- 4. Lifecycle & voice note queue (up to 32 notes per voice) ---- */

WASM_EXPORT void sound16_reset(void) {
    uint32_t i;
    for (i = 0U; i < SOUND16_MAX_VOICES; i++) {
        init_voice(i);
    }
    g_open = 0U;
    g_playing = 0U;
    g_noise_source = 0U;
    g_noise_duration = 0U;
    g_port61 = 0U;
    g_current_divisor = 0U;
    g_last_error = 0;
    g_last_pop_note = 0U;
    g_last_pop_freq = 0U;
    g_last_pop_duration = 0U;
    g_last_pop_divisor = 0U;
}

WASM_EXPORT int32_t sound16_open(void) {
    uint32_t i;
    if (g_open != 0U) {
        g_last_error = S_SERDVNA;
        return S_SERDVNA;
    }
    for (i = 0U; i < SOUND16_MAX_VOICES; i++) {
        init_voice(i);
    }
    g_open = 1U;
    g_playing = 0U;
    g_port61 = sound16_ppi_speaker_disable(g_port61);
    g_current_divisor = 0U;
    g_last_error = 0;
    return 1;
}

WASM_EXPORT int32_t sound16_close(void) {
    if (g_open == 0U) {
        g_last_error = S_SERDVNA;
        return S_SERDVNA;
    }
    g_playing = 0U;
    g_open = 0U;
    g_port61 = sound16_ppi_speaker_disable(g_port61);
    g_current_divisor = 0U;
    g_last_error = 0;
    return 0;
}

WASM_EXPORT int32_t sound16_set_voice_queue_size(uint32_t voice, uint32_t max_notes) {
    uint32_t idx;
    if (voice_index_ok(voice) == 0U) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }
    if (max_notes == 0U || max_notes > SOUND16_MAX_QUEUE_SIZE) {
        g_last_error = S_SEROFM;
        return S_SEROFM;
    }
    idx = voice - 1U;
    clear_voice_queue_internal(idx);
    g_voices[idx].capacity = max_notes;
    g_last_error = 0;
    return 0;
}

WASM_EXPORT int32_t sound16_set_voice_accent(
    uint32_t voice,
    uint32_t tempo,
    uint32_t volume,
    uint32_t mode,
    uint32_t staccato
) {
    uint32_t idx;
    if (voice_index_ok(voice) == 0U) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }
    if (sound16_is_valid_tempo(tempo) == 0U) {
        g_last_error = S_SERDTP;
        return S_SERDTP;
    }
    if (volume > 255U) {
        g_last_error = S_SERDVL;
        return S_SERDVL;
    }
    if (sound16_is_valid_mode(mode) == 0U) {
        g_last_error = S_SERDMD;
        return S_SERDMD;
    }
    idx = voice - 1U;
    g_voices[idx].tempo = tempo;
    g_voices[idx].volume = volume;
    g_voices[idx].accent_mode = mode;
    g_voices[idx].staccato = staccato;
    g_last_error = 0;
    return 0;
}

WASM_EXPORT int32_t sound16_set_voice_envelope(uint32_t voice, uint32_t shape, uint32_t repeat) {
    uint32_t idx;
    if (voice_index_ok(voice) == 0U) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }
    if (shape > SOUND16_MAX_ENVELOPE_SHAPE) {
        g_last_error = S_SERDSH;
        return S_SERDSH;
    }
    idx = voice - 1U;
    g_voices[idx].envelope_shape = shape;
    g_voices[idx].envelope_repeat = repeat;
    g_last_error = 0;
    return 0;
}

WASM_EXPORT int32_t sound16_set_sound_noise(uint32_t source, uint32_t duration) {
    if (sound16_is_valid_noise_source(source) == 0U) {
        g_last_error = S_SERDSR;
        return S_SERDSR;
    }
    g_noise_source = source;
    g_noise_duration = duration;
    g_last_error = 0;
    return 0;
}

WASM_EXPORT int32_t sound16_set_voice_note(
    uint32_t voice,
    uint32_t note_value,
    uint32_t length,
    uint32_t cdots
) {
    uint32_t idx;
    uint32_t freq;
    uint32_t divisor;
    uint32_t dur_ms;

    if (voice_index_ok(voice) == 0U) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }
    if (note_value > SOUND16_MAX_NOTE) {
        g_last_error = S_SERBDNT;
        return S_SERBDNT;
    }
    if (length == 0U || length > 64U) {
        g_last_error = S_SERDLN;
        return S_SERDLN;
    }
    if (cdots > 4U) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }

    idx = voice - 1U;
    freq = sound16_note_to_freq(note_value);
    divisor = sound16_freq_to_pit_divisor(freq);
    dur_ms = compute_note_duration_ms(g_voices[idx].tempo, length, cdots);

    if (push_entry_internal(idx, note_value, freq, dur_ms, divisor) == 0U) {
        return S_SERQFUL;
    }
    g_last_error = 0;
    return 0;
}

WASM_EXPORT int32_t sound16_set_voice_sound(
    uint32_t voice,
    uint32_t freq_hz,
    uint32_t duration_ms
) {
    uint32_t idx;
    uint32_t note;
    uint32_t divisor;

    if (voice_index_ok(voice) == 0U) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }
    if (freq_hz != 0U && (freq_hz < SOUND16_MIN_FREQ_HZ || freq_hz > SOUND16_MAX_FREQ_HZ)) {
        g_last_error = S_SERDFQ;
        return S_SERDFQ;
    }
    if (duration_ms < SOUND16_MIN_DURATION_MS || duration_ms > SOUND16_MAX_DURATION_MS) {
        g_last_error = S_SERDDR;
        return S_SERDDR;
    }

    idx = voice - 1U;
    note = sound16_freq_to_note(freq_hz);
    divisor = sound16_freq_to_pit_divisor(freq_hz);

    if (push_entry_internal(idx, note, freq_hz, duration_ms, divisor) == 0U) {
        return S_SERQFUL;
    }
    g_last_error = 0;
    return 0;
}

WASM_EXPORT int32_t sound16_queue_push(
    uint32_t voice,
    uint32_t note,
    uint32_t freq_hz,
    uint32_t duration_ms
) {
    uint32_t idx;
    uint32_t use_freq = freq_hz;
    uint32_t divisor;

    if (voice_index_ok(voice) == 0U) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }
    if (note > SOUND16_MAX_NOTE) {
        g_last_error = S_SERBDNT;
        return S_SERBDNT;
    }
    if (duration_ms < SOUND16_MIN_DURATION_MS || duration_ms > SOUND16_MAX_DURATION_MS) {
        g_last_error = S_SERDDR;
        return S_SERDDR;
    }
    if (use_freq == 0U && note > 0U) {
        use_freq = sound16_note_to_freq(note);
    }
    divisor = sound16_freq_to_pit_divisor(use_freq);
    idx = voice - 1U;
    if (push_entry_internal(idx, note, use_freq, duration_ms, divisor) == 0U) {
        return S_SERQFUL;
    }
    g_last_error = 0;
    return 0;
}

WASM_EXPORT int32_t sound16_queue_pop(uint32_t voice) {
    uint32_t idx;
    sound16_voice_t *v;
    sound16_entry_t *e;

    if (voice_index_ok(voice) == 0U) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }
    idx = voice - 1U;
    v = &g_voices[idx];
    if (v->count == 0U) {
        return S_QUEUEEMPTY;
    }

    e = &v->queue[v->head];
    g_last_pop_note = (uint32_t)e->note;
    g_last_pop_freq = (uint32_t)e->freq_hz;
    g_last_pop_duration = (uint32_t)e->duration_ms;
    g_last_pop_divisor = (uint32_t)e->divisor;

    v->head++;
    if (v->head >= SOUND16_MAX_QUEUE_SIZE) {
        v->head = 0U;
    }
    v->count--;
    if (v->threshold > 0U && v->count < v->threshold) {
        v->threshold_tripped = 1U;
    }
    g_last_error = 0;
    return 1;
}

WASM_EXPORT int32_t sound16_count_voice_notes(uint32_t voice) {
    if (voice_index_ok(voice) == 0U) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }
    return (int32_t)g_voices[voice - 1U].count;
}

WASM_EXPORT int32_t sound16_queue_clear(uint32_t voice) {
    uint32_t i;
    if (voice == 0U) {
        for (i = 0U; i < SOUND16_MAX_VOICES; i++) {
            clear_voice_queue_internal(i);
        }
        g_current_divisor = 0U;
        g_port61 = sound16_ppi_speaker_disable(g_port61);
        g_last_error = 0;
        return 0;
    }
    if (voice_index_ok(voice) == 0U) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }
    clear_voice_queue_internal(voice - 1U);
    if (voice == 1U) {
        g_current_divisor = 0U;
        g_port61 = sound16_ppi_speaker_disable(g_port61);
    }
    g_last_error = 0;
    return 0;
}

WASM_EXPORT int32_t sound16_set_voice_threshold(uint32_t voice, uint32_t threshold) {
    uint32_t idx;
    sound16_voice_t *v;

    if (voice_index_ok(voice) == 0U) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }
    idx = voice - 1U;
    v = &g_voices[idx];
    if (threshold > v->capacity) {
        g_last_error = S_SERDCC;
        return S_SERDCC;
    }
    v->threshold = threshold;
    v->threshold_tripped = (threshold > 0U && v->count < threshold) ? 1U : 0U;
    g_last_error = 0;
    return 0;
}

WASM_EXPORT uint32_t sound16_get_threshold_status(void) {
    uint32_t mask = 0U;
    uint32_t i;
    for (i = 0U; i < SOUND16_MAX_VOICES; i++) {
        if (g_voices[i].threshold_tripped != 0U) {
            mask |= (1U << i);
        }
    }
    return mask;
}

WASM_EXPORT uint32_t sound16_get_threshold_event(void) {
    return (sound16_get_threshold_status() != 0U) ? 1U : 0U;
}

WASM_EXPORT int32_t sound16_wait_sound_state(uint32_t state) {
    uint32_t i;
    uint32_t any_threshold = 0U;
    uint32_t all_threshold = 1U;
    uint32_t any_with_threshold = 0U;

    if (sound16_is_valid_wait_state(state) == 0U) {
        g_last_error = S_SERDST;
        return S_SERDST;
    }
    if (state == (uint32_t)S_QUEUEEMPTY) {
        for (i = 0U; i < SOUND16_MAX_VOICES; i++) {
            if (g_voices[i].count > 0U || g_voices[i].active_remaining_ms > 0U) {
                return 0;
            }
        }
        return 1;
    }
    for (i = 0U; i < SOUND16_MAX_VOICES; i++) {
        if (g_voices[i].threshold > 0U) {
            any_with_threshold = 1U;
            if (g_voices[i].count < g_voices[i].threshold) {
                any_threshold = 1U;
            } else {
                all_threshold = 0U;
            }
        }
    }
    if (state == (uint32_t)S_THRESHOLD) {
        return (any_threshold != 0U) ? 1 : 0;
    }
    return (any_with_threshold != 0U && all_threshold != 0U) ? 1 : 0;
}

WASM_EXPORT int32_t sound16_start_sound(void) {
    if (g_open == 0U) {
        g_last_error = S_SERDVNA;
        return S_SERDVNA;
    }
    g_playing = 1U;
    g_last_error = 0;
    return 0;
}

WASM_EXPORT int32_t sound16_stop_sound(void) {
    uint32_t i;
    g_playing = 0U;
    g_current_divisor = 0U;
    g_port61 = sound16_ppi_speaker_disable(g_port61);
    for (i = 0U; i < SOUND16_MAX_VOICES; i++) {
        g_voices[i].active_remaining_ms = 0U;
        g_voices[i].active_divisor = 0U;
        g_voices[i].active_note = 0U;
    }
    g_last_error = 0;
    return 0;
}

WASM_EXPORT int32_t sound16_sync_all_voices(void) {
    uint32_t i;
    for (i = 0U; i < SOUND16_MAX_VOICES; i++) {
        g_voices[i].active_remaining_ms = 0U;
    }
    g_last_error = 0;
    return 0;
}

WASM_EXPORT uint32_t sound16_step_ms(uint32_t elapsed_ms) {
    sound16_voice_t *v1 = &g_voices[0];
    if (g_playing == 0U) {
        return 0U;
    }
    if (v1->active_remaining_ms > elapsed_ms) {
        v1->active_remaining_ms -= elapsed_ms;
        return v1->active_divisor;
    }
    v1->active_remaining_ms = 0U;
    if (sound16_queue_pop(1U) == 1) {
        v1->active_note = (uint8_t)g_last_pop_note;
        v1->active_divisor = (uint16_t)g_last_pop_divisor;
        v1->active_remaining_ms = g_last_pop_duration;
        g_current_divisor = g_last_pop_divisor;
        if (g_current_divisor != 0U) {
            g_port61 = sound16_ppi_speaker_enable(g_port61);
        } else {
            g_port61 = sound16_ppi_speaker_disable(g_port61);
        }
        return g_current_divisor;
    }
    g_current_divisor = 0U;
    g_port61 = sound16_ppi_speaker_disable(g_port61);
    return 0U;
}

/* ---- 5. Readback accessors ---- */

WASM_EXPORT uint32_t sound16_is_playing(void) { return g_playing; }
WASM_EXPORT uint32_t sound16_get_current_divisor(void) { return g_current_divisor; }
WASM_EXPORT uint32_t sound16_get_current_port61(void) { return g_port61; }
WASM_EXPORT uint32_t sound16_get_noise_source(void) { return g_noise_source; }
WASM_EXPORT uint32_t sound16_get_noise_duration(void) { return g_noise_duration; }
WASM_EXPORT int32_t  sound16_get_last_error(void) { return g_last_error; }
WASM_EXPORT uint32_t sound16_last_pop_note(void) { return g_last_pop_note; }
WASM_EXPORT uint32_t sound16_last_pop_freq(void) { return g_last_pop_freq; }
WASM_EXPORT uint32_t sound16_last_pop_duration(void) { return g_last_pop_duration; }
WASM_EXPORT uint32_t sound16_last_pop_divisor(void) { return g_last_pop_divisor; }
