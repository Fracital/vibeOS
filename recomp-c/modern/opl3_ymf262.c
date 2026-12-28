/*
 * Standalone freestanding wasm32 Yamaha YMF262 (OPL3) / YM3812 (OPL2)
 * FM synthesizer register bank, lookup tables, ADSR envelope generator,
 * AdLib timers, and phase-modulation stereo PCM sample renderer.
 *
 * Specifications and origins:
 *   - Yamaha YMF262 (OPL3) / YM3812 (OPL2) hardware register map:
 *       0x388 (base + 0): Bank 0 address latch (W) / AdLib status (R: IRQ/T1/T2)
 *       0x389 (base + 1): Bank 0 data write (registers 0x00..0xFF)
 *       0x38A (base + 2): Bank 1 address latch (W) / high status (R: 0x00)
 *       0x38B (base + 3): Bank 1 data write (registers 0x100..0x1FF)
 *   - Global registers:
 *       0x01 bit 5: WSE (OPL2 waveform select enable)
 *       0x02: Timer 1 reload value (80 us tick)
 *       0x03: Timer 2 reload value (320 us tick)
 *       0x04: Timer control (IRQ reset, T1/T2 mask, T1/T2 start)
 *       0x08: CSM (bit 7), NTS note select (bit 6)
 *       0xBD: AM depth (bit 7), VIB depth (bit 6), rhythm mode (bit 5),
 *             percussion key-on bits (4..0)
 *       0x104: 4-operator connection select bits (5..0)
 *       0x105: OPL3 NEW mode enable (bit 0)
 *   - 18 channels (9 per bank) and 36 operator slots (18 per bank):
 *       0x20+slot: AM, VIB, EGT (sustaining), KSR, MULT
 *       0x40+slot: KSL, TL
 *       0x60+slot: AR, DR
 *       0x80+slot: SL, RR
 *       0xE0+slot: WS (0..7; masked to 0..3 when NEW=0, or 0 if WSE=0)
 *       0xA0+ch:   FNUM low 8 bits
 *       0xB0+ch:   KON (bit 5), BLOCK (bits 4..2), FNUM high 2 bits
 *       0xC0+ch:   CHD/CHC/CHB/CHA pan (bits 7..4), FB (bits 3..1), CNT (bit 0)
 *   - Authentic 256-entry log-sin and exp ROM lookup tables.
 *   - 49716 Hz native FM sample rate (14.31818 MHz / 288) with configurable
 *     output sample rate via fixed-point phase scaling.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static state and PCM buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit ABI parameters callable from JS use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;

#define OPL3_MODULE_VERSION     0x00030201u
#define OPL3_DEFAULT_BASE       0x388u
#define OPL3_NATIVE_RATE_HZ     49716u
#define OPL3_NUM_BANKS          2u
#define OPL3_CH_PER_BANK        9u
#define OPL3_NUM_CHANNELS       18u
#define OPL3_OP_PER_BANK        18u
#define OPL3_NUM_OPERATORS      36u
#define OPL3_PCM_MAX_FRAMES     2048u

/* Timer periods in microseconds. */
#define OPL3_T1_PERIOD_US       80u
#define OPL3_T2_PERIOD_US       320u

/* Status bits (read on base + 0). */
#define OPL3_STAT_IRQ           0x80u
#define OPL3_STAT_T1            0x40u
#define OPL3_STAT_T2            0x20u

/* Timer control bits (register 0x04). */
#define OPL3_TCTL_IRQ_RESET     0x80u
#define OPL3_TCTL_T1_MASK       0x40u
#define OPL3_TCTL_T2_MASK       0x20u
#define OPL3_TCTL_T2_START      0x02u
#define OPL3_TCTL_T1_START      0x01u

/* Envelope generator states. */
#define OPL_ENV_ATTACK          0u
#define OPL_ENV_DECAY           1u
#define OPL_ENV_SUSTAIN         2u
#define OPL_ENV_RELEASE         3u
#define OPL_ENV_OFF             4u

/* Max envelope attenuation (9-bit, 0x1FF = silence). */
#define OPL_ENV_SILENCE         0x1FFu

/* Phase accumulator constants (20-bit phase: 10-bit table index + 10-bit frac). */
#define OPL_PHASE_BITS          20u
#define OPL_PHASE_MASK          ((1u << OPL_PHASE_BITS) - 1u)
#define OPL_PHASE_SHIFT         10u

/* Authentic 256-entry quarter-wave log-sin ROM:
 * round(-log2(sin((i + 0.5) * pi / 512)) * 256) */
static const uint16_t g_logsin_rom[256] = {
    0x859u, 0x6C3u, 0x607u, 0x58Bu, 0x52Eu, 0x4E4u, 0x4A6u, 0x471u,
    0x443u, 0x41Au, 0x3F5u, 0x3D3u, 0x3B5u, 0x398u, 0x37Eu, 0x365u,
    0x34Eu, 0x339u, 0x324u, 0x311u, 0x2FFu, 0x2EDu, 0x2DCu, 0x2CDu,
    0x2BDu, 0x2AFu, 0x2A0u, 0x293u, 0x286u, 0x279u, 0x26Du, 0x261u,
    0x256u, 0x24Bu, 0x240u, 0x236u, 0x22Cu, 0x222u, 0x218u, 0x20Fu,
    0x206u, 0x1FDu, 0x1F5u, 0x1ECu, 0x1E4u, 0x1DCu, 0x1D4u, 0x1CDu,
    0x1C5u, 0x1BEu, 0x1B7u, 0x1B0u, 0x1A9u, 0x1A2u, 0x19Bu, 0x195u,
    0x18Fu, 0x188u, 0x182u, 0x17Cu, 0x177u, 0x171u, 0x16Bu, 0x166u,
    0x160u, 0x15Bu, 0x155u, 0x150u, 0x14Bu, 0x146u, 0x141u, 0x13Cu,
    0x137u, 0x133u, 0x12Eu, 0x129u, 0x125u, 0x121u, 0x11Cu, 0x118u,
    0x114u, 0x10Fu, 0x10Bu, 0x107u, 0x103u, 0x0FFu, 0x0FBu, 0x0F8u,
    0x0F4u, 0x0F0u, 0x0ECu, 0x0E9u, 0x0E5u, 0x0E2u, 0x0DEu, 0x0DBu,
    0x0D7u, 0x0D4u, 0x0D1u, 0x0CDu, 0x0CAu, 0x0C7u, 0x0C4u, 0x0C1u,
    0x0BEu, 0x0BBu, 0x0B8u, 0x0B5u, 0x0B2u, 0x0AFu, 0x0ACu, 0x0A9u,
    0x0A7u, 0x0A4u, 0x0A1u, 0x09Fu, 0x09Cu, 0x099u, 0x097u, 0x094u,
    0x092u, 0x08Fu, 0x08Du, 0x08Au, 0x088u, 0x086u, 0x083u, 0x081u,
    0x07Fu, 0x07Du, 0x07Au, 0x078u, 0x076u, 0x074u, 0x072u, 0x070u,
    0x06Eu, 0x06Cu, 0x06Au, 0x068u, 0x066u, 0x064u, 0x062u, 0x060u,
    0x05Eu, 0x05Cu, 0x05Bu, 0x059u, 0x057u, 0x055u, 0x053u, 0x052u,
    0x050u, 0x04Eu, 0x04Du, 0x04Bu, 0x04Au, 0x048u, 0x046u, 0x045u,
    0x043u, 0x042u, 0x040u, 0x03Fu, 0x03Eu, 0x03Cu, 0x03Bu, 0x039u,
    0x038u, 0x037u, 0x035u, 0x034u, 0x033u, 0x031u, 0x030u, 0x02Fu,
    0x02Eu, 0x02Du, 0x02Bu, 0x02Au, 0x029u, 0x028u, 0x027u, 0x026u,
    0x025u, 0x024u, 0x023u, 0x022u, 0x021u, 0x020u, 0x01Fu, 0x01Eu,
    0x01Du, 0x01Cu, 0x01Bu, 0x01Au, 0x019u, 0x018u, 0x017u, 0x017u,
    0x016u, 0x015u, 0x014u, 0x014u, 0x013u, 0x012u, 0x011u, 0x011u,
    0x010u, 0x00Fu, 0x00Fu, 0x00Eu, 0x00Du, 0x00Du, 0x00Cu, 0x00Cu,
    0x00Bu, 0x00Au, 0x00Au, 0x009u, 0x009u, 0x008u, 0x008u, 0x007u,
    0x007u, 0x007u, 0x006u, 0x006u, 0x005u, 0x005u, 0x005u, 0x004u,
    0x004u, 0x004u, 0x003u, 0x003u, 0x003u, 0x002u, 0x002u, 0x002u,
    0x002u, 0x001u, 0x001u, 0x001u, 0x001u, 0x001u, 0x001u, 0x001u,
    0x000u, 0x000u, 0x000u, 0x000u, 0x000u, 0x000u, 0x000u, 0x000u,
};

/* Authentic 256-entry base-2 exponential ROM:
 * round((2^((255 - i) / 256) - 1) * 1024) */
static const uint16_t g_exp_rom[256] = {
    0x3FAu, 0x3F5u, 0x3EFu, 0x3EAu, 0x3E4u, 0x3DFu, 0x3DAu, 0x3D4u,
    0x3CFu, 0x3C9u, 0x3C4u, 0x3BFu, 0x3B9u, 0x3B4u, 0x3AEu, 0x3A9u,
    0x3A4u, 0x39Fu, 0x399u, 0x394u, 0x38Fu, 0x38Au, 0x384u, 0x37Fu,
    0x37Au, 0x375u, 0x370u, 0x36Au, 0x365u, 0x360u, 0x35Bu, 0x356u,
    0x351u, 0x34Cu, 0x347u, 0x342u, 0x33Du, 0x338u, 0x333u, 0x32Eu,
    0x329u, 0x324u, 0x31Fu, 0x31Au, 0x315u, 0x310u, 0x30Bu, 0x306u,
    0x302u, 0x2FDu, 0x2F8u, 0x2F3u, 0x2EEu, 0x2E9u, 0x2E5u, 0x2E0u,
    0x2DBu, 0x2D6u, 0x2D2u, 0x2CDu, 0x2C8u, 0x2C4u, 0x2BFu, 0x2BAu,
    0x2B5u, 0x2B1u, 0x2ACu, 0x2A8u, 0x2A3u, 0x29Eu, 0x29Au, 0x295u,
    0x291u, 0x28Cu, 0x288u, 0x283u, 0x27Fu, 0x27Au, 0x276u, 0x271u,
    0x26Du, 0x268u, 0x264u, 0x25Fu, 0x25Bu, 0x257u, 0x252u, 0x24Eu,
    0x249u, 0x245u, 0x241u, 0x23Cu, 0x238u, 0x234u, 0x230u, 0x22Bu,
    0x227u, 0x223u, 0x21Eu, 0x21Au, 0x216u, 0x212u, 0x20Eu, 0x209u,
    0x205u, 0x201u, 0x1FDu, 0x1F9u, 0x1F5u, 0x1F0u, 0x1ECu, 0x1E8u,
    0x1E4u, 0x1E0u, 0x1DCu, 0x1D8u, 0x1D4u, 0x1D0u, 0x1CCu, 0x1C8u,
    0x1C4u, 0x1C0u, 0x1BCu, 0x1B8u, 0x1B4u, 0x1B0u, 0x1ACu, 0x1A8u,
    0x1A4u, 0x1A0u, 0x19Cu, 0x199u, 0x195u, 0x191u, 0x18Du, 0x189u,
    0x185u, 0x181u, 0x17Eu, 0x17Au, 0x176u, 0x172u, 0x16Fu, 0x16Bu,
    0x167u, 0x163u, 0x160u, 0x15Cu, 0x158u, 0x154u, 0x151u, 0x14Du,
    0x149u, 0x146u, 0x142u, 0x13Eu, 0x13Bu, 0x137u, 0x134u, 0x130u,
    0x12Cu, 0x129u, 0x125u, 0x122u, 0x11Eu, 0x11Bu, 0x117u, 0x114u,
    0x110u, 0x10Cu, 0x109u, 0x106u, 0x102u, 0x0FFu, 0x0FBu, 0x0F8u,
    0x0F4u, 0x0F1u, 0x0EDu, 0x0EAu, 0x0E7u, 0x0E3u, 0x0E0u, 0x0DCu,
    0x0D9u, 0x0D6u, 0x0D2u, 0x0CFu, 0x0CCu, 0x0C8u, 0x0C5u, 0x0C2u,
    0x0BEu, 0x0BBu, 0x0B8u, 0x0B5u, 0x0B1u, 0x0AEu, 0x0ABu, 0x0A8u,
    0x0A4u, 0x0A1u, 0x09Eu, 0x09Bu, 0x098u, 0x094u, 0x091u, 0x08Eu,
    0x08Bu, 0x088u, 0x085u, 0x082u, 0x07Eu, 0x07Bu, 0x078u, 0x075u,
    0x072u, 0x06Fu, 0x06Cu, 0x069u, 0x066u, 0x063u, 0x060u, 0x05Du,
    0x05Au, 0x057u, 0x054u, 0x051u, 0x04Eu, 0x04Bu, 0x048u, 0x045u,
    0x042u, 0x03Fu, 0x03Cu, 0x039u, 0x036u, 0x033u, 0x030u, 0x02Du,
    0x02Au, 0x028u, 0x025u, 0x022u, 0x01Fu, 0x01Cu, 0x019u, 0x016u,
    0x014u, 0x011u, 0x00Eu, 0x00Bu, 0x008u, 0x006u, 0x003u, 0x000u,
};

/* OPL3 phase multiplier table (x2 so 0.5 -> 1, 1 -> 2, ..., 15 -> 30). */
static const BYTE g_mult_table[16] = {
    1u, 2u, 4u, 6u, 8u, 10u, 12u, 14u,
    16u, 18u, 20u, 20u, 24u, 24u, 30u, 30u,
};

/* KSL (Key Scale Level) attenuation curve indexed by FNUM[9:6]. */
static const BYTE g_ksl_rom[16] = {
    0u, 32u, 40u, 45u, 48u, 51u, 53u, 55u,
    56u, 58u, 59u, 60u, 61u, 62u, 63u, 64u,
};

/* KSL shift amount indexed by KSL register field (0..3). */
static const BYTE g_ksl_shift[4] = {
    8u, 1u, 2u, 0u,
};

/* Modulator operator register offset for each of the 9 channels in a bank.
 * Carrier offset is modulator offset + 3. */
static const BYTE g_ch_mod_off[OPL3_CH_PER_BANK] = {
    0x00u, 0x01u, 0x02u,
    0x08u, 0x09u, 0x0Au,
    0x10u, 0x11u, 0x12u,
};

/* Maps operator register offset (0x00..0x15) to local slot index (0..17), or 0xFF. */
static const BYTE g_off_to_slot[0x16] = {
    0u, 1u, 2u, 3u, 4u, 5u, 0xFFu, 0xFFu,
    6u, 7u, 8u, 9u, 10u, 11u, 0xFFu, 0xFFu,
    12u, 13u, 14u, 15u, 16u, 17u,
};

/* Maps local slot index (0..17) to local channel index (0..8). */
static const BYTE g_slot_to_ch[OPL3_OP_PER_BANK] = {
    0u, 1u, 2u, 0u, 1u, 2u,
    3u, 4u, 5u, 3u, 4u, 5u,
    6u, 7u, 8u, 6u, 7u, 8u,
};

/* Envelope generator increment rows (8-step pattern for each rate_lo/high tier). */
static const BYTE g_eg_inc[15][8] = {
    { 0u, 1u, 0u, 1u, 0u, 1u, 0u, 1u }, /* 0 */
    { 0u, 1u, 0u, 1u, 1u, 1u, 0u, 1u }, /* 1 */
    { 0u, 1u, 1u, 1u, 0u, 1u, 1u, 1u }, /* 2 */
    { 0u, 1u, 1u, 1u, 1u, 1u, 1u, 1u }, /* 3 */
    { 1u, 1u, 1u, 1u, 1u, 1u, 1u, 1u }, /* 4 */
    { 1u, 1u, 1u, 2u, 1u, 1u, 1u, 2u }, /* 5 */
    { 1u, 2u, 1u, 2u, 1u, 2u, 1u, 2u }, /* 6 */
    { 1u, 2u, 2u, 2u, 1u, 2u, 2u, 2u }, /* 7 */
    { 2u, 2u, 2u, 2u, 2u, 2u, 2u, 2u }, /* 8 */
    { 2u, 2u, 2u, 4u, 2u, 2u, 2u, 4u }, /* 9 */
    { 2u, 4u, 2u, 4u, 2u, 4u, 2u, 4u }, /* 10 */
    { 2u, 4u, 4u, 4u, 2u, 4u, 4u, 4u }, /* 11 */
    { 4u, 4u, 4u, 4u, 4u, 4u, 4u, 4u }, /* 12 */
    { 8u, 8u, 8u, 8u, 8u, 8u, 8u, 8u }, /* 13 */
    { 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u }, /* 14: muted/zero */
};

/* Vibrato depth table (8-step LFO indexed by top 3 bits of FNUM). */
static const int8_t g_vib_table[8] = {
    0, 1, 2, 1, 0, -1, -2, -1,
};

typedef struct {
    /* Decoded parameters from registers 0x20/0x40/0x60/0x80/0xE0. */
    BYTE am;
    BYTE vib;
    BYTE egt;
    BYTE ksr;
    BYTE mult;
    BYTE ksl;
    BYTE tl;
    BYTE ar;
    BYTE dr;
    BYTE sl;
    BYTE rr;
    BYTE ws;

    /* Runtime oscillator and envelope state. */
    BYTE env_state;
    BYTE key_on;
    BYTE ksl_atten;
    BYTE pad0;
    WORD env_level;   /* 0..0x1FF (0 = max, 0x1FF = silence) */
    WORD env_total;   /* cached env + tl + ksl + am */
    DWORD phase;      /* 20-bit fixed point phase accumulator */
    int16_t out;      /* last sample output (13-bit signed range) */
    int16_t fb0;      /* feedback history sample 0 */
    int16_t fb1;      /* feedback history sample 1 */
    int16_t pad1;
} OplOperator;

typedef struct {
    /* Decoded parameters from registers 0xA0/0xB0/0xC0. */
    WORD fnum;
    BYTE block;
    BYTE kon;
    BYTE fb;
    BYTE cnt;
    BYTE cha; /* left */
    BYTE chb; /* right */
    BYTE chc;
    BYTE chd;
    BYTE pad0;
    BYTE pad1;
    DWORD phase_inc;
} OplChannel;

/* Static chip state (no large stack allocations, zero imports). */
static WORD g_base_port;
static BYTE g_index_lo;
static BYTE g_index_hi;
static BYTE g_regs[OPL3_NUM_BANKS][256];

/* Global mode flags. */
static BYTE g_wse;
static BYTE g_csm;
static BYTE g_nts;
static BYTE g_am_depth;
static BYTE g_vib_depth;
static BYTE g_rhythm_en;
static BYTE g_rhythm_bits;
static BYTE g_conn_4op;
static BYTE g_new_mode;

/* AdLib timers. */
static BYTE  g_t1_reload;
static BYTE  g_t2_reload;
static BYTE  g_t1_mask;
static BYTE  g_t2_mask;
static BYTE  g_t1_run;
static BYTE  g_t2_run;
static BYTE  g_status;
static DWORD g_t1_accum_us;
static DWORD g_t2_accum_us;
static DWORD g_t1_period_us;
static DWORD g_t2_period_us;
static DWORD g_t1_irq_count;
static DWORD g_t2_irq_count;

/* Sample rate conversion state. */
static DWORD g_sample_rate_hz;
static DWORD g_phase_rate_scale; /* Q16 fixed-point: (49716 << 16) / sample_rate */
static DWORD g_eg_timer;
static DWORD g_eg_shift_cnt;
static DWORD g_lfo_am_cnt;
static DWORD g_lfo_vib_cnt;
static DWORD g_am_val;
static DWORD g_reg_write_count;
static DWORD g_frames_rendered;

/* Channels and operators. */
static OplChannel  g_ch[OPL3_NUM_CHANNELS];
static OplOperator g_op[OPL3_NUM_OPERATORS];

/* Static stereo interleaved int16 PCM output buffer (L, R pairs). */
static int16_t g_pcm_buf[OPL3_PCM_MAX_FRAMES * 2u];

INTERNAL void zero_bytes(void *ptr, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)ptr;
    DWORD i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL BYTE op_global_for_ch(DWORD ch_idx, BYTE is_carrier) {
    DWORD bank = ch_idx / OPL3_CH_PER_BANK;
    DWORD local_ch = ch_idx % OPL3_CH_PER_BANK;
    BYTE mod_off = g_ch_mod_off[local_ch];
    BYTE slot = g_off_to_slot[mod_off + (is_carrier ? 3u : 0u)];
    return (BYTE)(bank * OPL3_OP_PER_BANK + slot);
}

INTERNAL void update_status_irq(void) {
    BYTE active = 0u;
    if ((g_status & OPL3_STAT_T1) != 0u && g_t1_mask == 0u) {
        active = 1u;
    }
    if ((g_status & OPL3_STAT_T2) != 0u && g_t2_mask == 0u) {
        active = 1u;
    }
    if (active != 0u) {
        g_status = (BYTE)(g_status | OPL3_STAT_IRQ);
    } else {
        g_status = (BYTE)(g_status & (BYTE)(~OPL3_STAT_IRQ));
    }
}

INTERNAL void recompute_timer_periods(void) {
    DWORD t1_ticks = 256u - (DWORD)g_t1_reload;
    DWORD t2_ticks = 256u - (DWORD)g_t2_reload;
    g_t1_period_us = t1_ticks * OPL3_T1_PERIOD_US;
    g_t2_period_us = t2_ticks * OPL3_T2_PERIOD_US;
}

INTERNAL void recompute_op_ksl(DWORD op_idx) {
    OplOperator *op = &g_op[op_idx];
    DWORD bank = op_idx / OPL3_OP_PER_BANK;
    DWORD local_slot = op_idx % OPL3_OP_PER_BANK;
    DWORD ch_idx = bank * OPL3_CH_PER_BANK + g_slot_to_ch[local_slot];
    OplChannel *ch = &g_ch[ch_idx];
    int32_t ksl_base = (int32_t)g_ksl_rom[(ch->fnum >> 6) & 0x0Fu] - (int32_t)((7u - ch->block) << 3);
    if (ksl_base < 0) {
        ksl_base = 0;
    }
    if (op->ksl == 0u) {
        op->ksl_atten = 0u;
    } else {
        /* 1.5/3/6 dB/oct scaled to 0.1875 dB envelope units. */
        op->ksl_atten = (BYTE)(((DWORD)ksl_base << 1) >> g_ksl_shift[op->ksl]);
    }
}

INTERNAL void recompute_ch_freq(DWORD ch_idx) {
    OplChannel *ch = &g_ch[ch_idx];
    /* Base phase increment at 49716 Hz: (fnum << block) >> 1. */
    ch->phase_inc = ((DWORD)ch->fnum << ch->block) >> 1;
    recompute_op_ksl(op_global_for_ch(ch_idx, 0u));
    recompute_op_ksl(op_global_for_ch(ch_idx, 1u));
}

INTERNAL DWORD calc_eff_rate(const OplOperator *op, const OplChannel *ch, BYTE raw_rate) {
    DWORD rof;
    DWORD ksr_shift;
    DWORD rate;
    if (raw_rate == 0u) {
        return 0u;
    }
    rof = ((DWORD)ch->block << 1) |
          (g_nts ? (((DWORD)ch->fnum >> 8) & 1u) : (((DWORD)ch->fnum >> 9) & 1u));
    ksr_shift = op->ksr ? rof : (rof >> 2);
    rate = ((DWORD)raw_rate << 2) + ksr_shift;
    if (rate > 63u) {
        rate = 63u;
    }
    return rate;
}

INTERNAL void op_key_on(DWORD op_idx) {
    OplOperator *op = &g_op[op_idx];
    DWORD bank = op_idx / OPL3_OP_PER_BANK;
    DWORD local_slot = op_idx % OPL3_OP_PER_BANK;
    DWORD ch_idx = bank * OPL3_CH_PER_BANK + g_slot_to_ch[local_slot];
    OplChannel *ch = &g_ch[ch_idx];
    DWORD ar_eff;
    if (op->key_on == 0u) {
        op->key_on = 1u;
        op->phase = 0u;
        ar_eff = calc_eff_rate(op, ch, op->ar);
        if (ar_eff >= 60u) {
            op->env_level = 0u;
            op->env_state = OPL_ENV_DECAY;
        } else {
            op->env_state = OPL_ENV_ATTACK;
        }
    }
}

INTERNAL void op_key_off(DWORD op_idx) {
    OplOperator *op = &g_op[op_idx];
    if (op->key_on != 0u) {
        op->key_on = 0u;
        if (op->env_state != OPL_ENV_OFF) {
            op->env_state = OPL_ENV_RELEASE;
        }
    }
}

INTERNAL BYTE op_effective_ws(const OplOperator *op) {
    if (g_new_mode != 0u) {
        return (BYTE)(op->ws & 0x07u);
    }
    if (g_wse != 0u) {
        return (BYTE)(op->ws & 0x03u);
    }
    return 0u;
}

/* Compute signed linear sample from 10-bit phase, waveform, and attenuation.
 * Phase is 0..1023 (full 2*pi period). Attenuation is in 0.1875 dB steps
 * (shifted by 3 internally: 256 = 6 dB = 1 octave). */
INTERNAL int16_t eval_waveform(DWORD phase10, BYTE ws, DWORD atten_total) {
    DWORD p = phase10 & 0x3FFu;
    DWORD neg = 0u;
    DWORD sin_idx = 0u;
    DWORD log_val;
    DWORD idx;
    DWORD shift;
    int32_t lin;

    switch (ws & 0x07u) {
    case 0u: /* Full sine */
        if ((p & 0x200u) != 0u) {
            neg = 1u;
        }
        sin_idx = (p & 0x100u) ? (0xFFu - (p & 0xFFu)) : (p & 0xFFu);
        log_val = g_logsin_rom[sin_idx];
        break;
    case 1u: /* Half sine (positive half only) */
        if ((p & 0x200u) != 0u) {
            return 0;
        }
        sin_idx = (p & 0x100u) ? (0xFFu - (p & 0xFFu)) : (p & 0xFFu);
        log_val = g_logsin_rom[sin_idx];
        break;
    case 2u: /* Abs sine */
        sin_idx = (p & 0x100u) ? (0xFFu - (p & 0xFFu)) : (p & 0xFFu);
        log_val = g_logsin_rom[sin_idx];
        break;
    case 3u: /* Pulse sine (first quarter of each half-wave) */
        if ((p & 0x100u) != 0u) {
            return 0;
        }
        sin_idx = p & 0xFFu;
        log_val = g_logsin_rom[sin_idx];
        break;
    case 4u: /* Double-speed sine, first half only */
        if ((p & 0x200u) != 0u) {
            return 0;
        }
        if ((p & 0x100u) != 0u) {
            neg = 1u;
        }
        sin_idx = (p & 0x80u) ? (0xFFu - ((p << 1) & 0xFFu)) : ((p << 1) & 0xFFu);
        log_val = g_logsin_rom[sin_idx];
        break;
    case 5u: /* Double-speed abs sine, first half only */
        if ((p & 0x200u) != 0u) {
            return 0;
        }
        sin_idx = (p & 0x80u) ? (0xFFu - ((p << 1) & 0xFFu)) : ((p << 1) & 0xFFu);
        log_val = g_logsin_rom[sin_idx];
        break;
    case 6u: /* Square wave */
        if ((p & 0x200u) != 0u) {
            neg = 1u;
        }
        log_val = 0u;
        break;
    default: /* 7: Derived square (exponential-like sawtooth) */
        if ((p & 0x200u) != 0u) {
            neg = 1u;
            log_val = (0x1FFu - (p & 0x1FFu)) << 3;
        } else {
            log_val = (p & 0x1FFu) << 3;
        }
        break;
    }

    log_val += (atten_total << 3);
    idx = log_val & 0xFFu;
    shift = log_val >> 8;
    if (shift >= 14u) {
        return 0;
    }
    lin = (int32_t)(((DWORD)g_exp_rom[idx] + 1024u) << 1) >> shift;
    return (int16_t)(neg ? -lin : lin);
}

INTERNAL void step_envelope_op(DWORD op_idx) {
    OplOperator *op = &g_op[op_idx];
    DWORD bank = op_idx / OPL3_OP_PER_BANK;
    DWORD local_slot = op_idx % OPL3_OP_PER_BANK;
    DWORD ch_idx = bank * OPL3_CH_PER_BANK + g_slot_to_ch[local_slot];
    OplChannel *ch = &g_ch[ch_idx];
    BYTE raw_rate = 0u;
    DWORD eff_rate;
    DWORD rate_hi;
    DWORD rate_lo;
    DWORD eg_shift;
    DWORD inc_row;
    DWORD step_idx;
    DWORD inc;
    DWORD sustain_level;

    switch (op->env_state) {
    case OPL_ENV_ATTACK:
        raw_rate = op->ar;
        break;
    case OPL_ENV_DECAY:
        raw_rate = op->dr;
        break;
    case OPL_ENV_SUSTAIN:
        if (op->egt != 0u) {
            return;
        }
        raw_rate = op->rr;
        break;
    case OPL_ENV_RELEASE:
        raw_rate = op->rr;
        break;
    default:
        op->env_level = OPL_ENV_SILENCE;
        return;
    }

    eff_rate = calc_eff_rate(op, ch, raw_rate);
    if (eff_rate == 0u) {
        return;
    }

    rate_hi = eff_rate >> 2;
    rate_lo = eff_rate & 3u;
    if (rate_hi < 12u) {
        eg_shift = 12u - rate_hi;
        if ((g_eg_timer & ((1u << eg_shift) - 1u)) != 0u) {
            return;
        }
        step_idx = (g_eg_timer >> eg_shift) & 7u;
        inc_row = rate_lo;
    } else if (rate_hi == 15u) {
        step_idx = g_eg_timer & 7u;
        inc_row = 13u;
    } else {
        step_idx = g_eg_timer & 7u;
        inc_row = ((rate_hi - 12u) << 2) + rate_lo;
        if (inc_row > 13u) {
            inc_row = 13u;
        }
    }

    inc = g_eg_inc[inc_row][step_idx];
    if (inc == 0u) {
        return;
    }

    if (op->env_state == OPL_ENV_ATTACK) {
        if (rate_hi >= 15u) {
            op->env_level = 0u;
        } else {
            DWORD delta = (((DWORD)(~op->env_level & OPL_ENV_SILENCE)) * inc) >> 4;
            if (delta == 0u) {
                delta = 1u;
            }
            if (delta >= op->env_level) {
                op->env_level = 0u;
            } else {
                op->env_level = (WORD)(op->env_level - delta);
            }
        }
        if (op->env_level == 0u) {
            op->env_state = OPL_ENV_DECAY;
        }
    } else {
        DWORD next_env = (DWORD)op->env_level + inc;
        if (next_env >= OPL_ENV_SILENCE) {
            op->env_level = OPL_ENV_SILENCE;
            op->env_state = OPL_ENV_OFF;
            return;
        }
        op->env_level = (WORD)next_env;
        if (op->env_state == OPL_ENV_DECAY) {
            sustain_level = (op->sl == 15u) ? 31u : (DWORD)op->sl;
            if ((op->env_level >> 4) >= sustain_level) {
                op->env_state = OPL_ENV_SUSTAIN;
            }
        }
    }
}

INTERNAL int16_t eval_operator(DWORD op_idx, const OplChannel *ch, int32_t phase_mod, BYTE use_feedback, BYTE fb_val) {
    OplOperator *op = &g_op[op_idx];
    DWORD eff_inc = ch->phase_inc;
    DWORD phase10;
    DWORD atten;
    int32_t mod = phase_mod;
    int16_t sample;

    /* Vibrato modulation when enabled on operator. */
    if (op->vib != 0u) {
        DWORD fnum_top = (ch->fnum >> 7) & 7u;
        int32_t delta = g_vib_table[(g_lfo_vib_cnt >> 10) & 7u];
        int32_t vib_adj = (delta * (int32_t)fnum_top) >> (g_vib_depth ? 0 : 1);
        int32_t adj_fnum = (int32_t)ch->fnum + vib_adj;
        if (adj_fnum < 0) {
            adj_fnum = 0;
        }
        eff_inc = ((DWORD)adj_fnum << ch->block) >> 1;
    }

    /* Apply multiplier and output sample-rate scale. */
    eff_inc = (eff_inc * (DWORD)g_mult_table[op->mult]) >> 1;
    eff_inc = (DWORD)(((uint64_t)eff_inc * (uint64_t)g_phase_rate_scale) >> 16);

    if (use_feedback != 0u && fb_val != 0u) {
        mod += ((int32_t)op->fb0 + (int32_t)op->fb1) >> (9u - fb_val);
    }

    phase10 = (DWORD)(((int32_t)(op->phase >> OPL_PHASE_SHIFT) + mod) & 0x3FF);
    op->phase = (op->phase + eff_inc) & OPL_PHASE_MASK;

    atten = (DWORD)op->env_level + ((DWORD)op->tl << 2) + (DWORD)op->ksl_atten;
    if (op->am != 0u) {
        atten += g_am_val;
    }
    if (atten > OPL_ENV_SILENCE) {
        atten = OPL_ENV_SILENCE;
    }
    op->env_total = (WORD)atten;

    sample = eval_waveform(phase10, op_effective_ws(op), atten);
    op->fb1 = op->fb0;
    op->fb0 = sample;
    op->out = sample;
    return sample;
}

INTERNAL void apply_op_reg(DWORD bank, BYTE reg_base, BYTE slot_off, BYTE val) {
    BYTE slot;
    DWORD op_idx;
    OplOperator *op;
    if (slot_off >= 0x16u) {
        return;
    }
    slot = g_off_to_slot[slot_off];
    if (slot == 0xFFu) {
        return;
    }
    op_idx = bank * OPL3_OP_PER_BANK + (DWORD)slot;
    op = &g_op[op_idx];

    switch (reg_base) {
    case 0x20u:
        op->am = (BYTE)((val >> 7) & 1u);
        op->vib = (BYTE)((val >> 6) & 1u);
        op->egt = (BYTE)((val >> 5) & 1u);
        op->ksr = (BYTE)((val >> 4) & 1u);
        op->mult = (BYTE)(val & 0x0Fu);
        break;
    case 0x40u:
        op->ksl = (BYTE)((val >> 6) & 0x03u);
        op->tl = (BYTE)(val & 0x3Fu);
        recompute_op_ksl(op_idx);
        break;
    case 0x60u:
        op->ar = (BYTE)((val >> 4) & 0x0Fu);
        op->dr = (BYTE)(val & 0x0Fu);
        break;
    case 0x80u:
        op->sl = (BYTE)((val >> 4) & 0x0Fu);
        op->rr = (BYTE)(val & 0x0Fu);
        break;
    case 0xE0u:
        op->ws = (BYTE)(val & 0x07u);
        break;
    default:
        break;
    }
}

INTERNAL void apply_reg_write(DWORD bank, BYTE reg, BYTE val) {
    DWORD ch_idx;
    OplChannel *ch;
    g_regs[bank][reg] = val;
    g_reg_write_count++;

    if (bank == 0u) {
        switch (reg) {
        case 0x01u:
            g_wse = (BYTE)((val >> 5) & 1u);
            return;
        case 0x02u:
            g_t1_reload = val;
            recompute_timer_periods();
            return;
        case 0x03u:
            g_t2_reload = val;
            recompute_timer_periods();
            return;
        case 0x04u:
            if ((val & OPL3_TCTL_IRQ_RESET) != 0u) {
                g_status = 0u;
                return;
            }
            g_t1_mask = (BYTE)((val & OPL3_TCTL_T1_MASK) ? 1u : 0u);
            g_t2_mask = (BYTE)((val & OPL3_TCTL_T2_MASK) ? 1u : 0u);
            if ((val & OPL3_TCTL_T1_START) != 0u && g_t1_run == 0u) {
                g_t1_accum_us = 0u;
                recompute_timer_periods();
            }
            if ((val & OPL3_TCTL_T2_START) != 0u && g_t2_run == 0u) {
                g_t2_accum_us = 0u;
                recompute_timer_periods();
            }
            g_t1_run = (BYTE)((val & OPL3_TCTL_T1_START) ? 1u : 0u);
            g_t2_run = (BYTE)((val & OPL3_TCTL_T2_START) ? 1u : 0u);
            update_status_irq();
            return;
        case 0x08u:
            g_csm = (BYTE)((val >> 7) & 1u);
            g_nts = (BYTE)((val >> 6) & 1u);
            return;
        case 0xBDu:
            g_am_depth = (BYTE)((val >> 7) & 1u);
            g_vib_depth = (BYTE)((val >> 6) & 1u);
            g_rhythm_en = (BYTE)((val >> 5) & 1u);
            g_rhythm_bits = (BYTE)(val & 0x1Fu);
            return;
        default:
            break;
        }
    } else {
        if (reg == 0x04u) {
            g_conn_4op = (BYTE)(val & 0x3Fu);
            return;
        }
        if (reg == 0x05u) {
            g_new_mode = (BYTE)(val & 0x01u);
            return;
        }
    }

    if (reg >= 0x20u && reg <= 0x35u) {
        apply_op_reg(bank, 0x20u, (BYTE)(reg - 0x20u), val);
    } else if (reg >= 0x40u && reg <= 0x55u) {
        apply_op_reg(bank, 0x40u, (BYTE)(reg - 0x40u), val);
    } else if (reg >= 0x60u && reg <= 0x75u) {
        apply_op_reg(bank, 0x60u, (BYTE)(reg - 0x60u), val);
    } else if (reg >= 0x80u && reg <= 0x95u) {
        apply_op_reg(bank, 0x80u, (BYTE)(reg - 0x80u), val);
    } else if (reg >= 0xE0u && reg <= 0xF5u) {
        apply_op_reg(bank, 0xE0u, (BYTE)(reg - 0xE0u), val);
    } else if (reg >= 0xA0u && reg <= 0xA8u) {
        ch_idx = bank * OPL3_CH_PER_BANK + (DWORD)(reg - 0xA0u);
        ch = &g_ch[ch_idx];
        ch->fnum = (WORD)((ch->fnum & 0x0300u) | (WORD)val);
        recompute_ch_freq(ch_idx);
    } else if (reg >= 0xB0u && reg <= 0xB8u) {
        BYTE new_kon = (BYTE)((val >> 5) & 1u);
        BYTE mod_op;
        BYTE car_op;
        ch_idx = bank * OPL3_CH_PER_BANK + (DWORD)(reg - 0xB0u);
        ch = &g_ch[ch_idx];
        ch->fnum = (WORD)((ch->fnum & 0x00FFu) | (((WORD)(val & 0x03u)) << 8));
        ch->block = (BYTE)((val >> 2) & 0x07u);
        recompute_ch_freq(ch_idx);
        mod_op = op_global_for_ch(ch_idx, 0u);
        car_op = op_global_for_ch(ch_idx, 1u);
        if (new_kon != 0u && ch->kon == 0u) {
            op_key_on(mod_op);
            op_key_on(car_op);
        } else if (new_kon == 0u && ch->kon != 0u) {
            op_key_off(mod_op);
            op_key_off(car_op);
        }
        ch->kon = new_kon;
    } else if (reg >= 0xC0u && reg <= 0xC8u) {
        ch_idx = bank * OPL3_CH_PER_BANK + (DWORD)(reg - 0xC0u);
        ch = &g_ch[ch_idx];
        ch->chd = (BYTE)((val >> 7) & 1u);
        ch->chc = (BYTE)((val >> 6) & 1u);
        ch->chb = (BYTE)((val >> 5) & 1u);
        ch->cha = (BYTE)((val >> 4) & 1u);
        ch->fb  = (BYTE)((val >> 1) & 0x07u);
        ch->cnt = (BYTE)(val & 0x01u);
    }
}

INTERNAL BYTE ch_is_4op_primary(DWORD ch_idx) {
    if (g_new_mode == 0u) {
        return 0u;
    }
    if (ch_idx < 3u) {
        return (BYTE)((g_conn_4op >> ch_idx) & 1u);
    }
    if (ch_idx >= 9u && ch_idx < 12u) {
        return (BYTE)((g_conn_4op >> (ch_idx - 6u)) & 1u);
    }
    return 0u;
}

INTERNAL BYTE ch_is_4op_secondary(DWORD ch_idx) {
    if (g_new_mode == 0u) {
        return 0u;
    }
    if (ch_idx >= 3u && ch_idx < 6u) {
        return (BYTE)((g_conn_4op >> (ch_idx - 3u)) & 1u);
    }
    if (ch_idx >= 12u && ch_idx < 15u) {
        return (BYTE)((g_conn_4op >> (ch_idx - 9u)) & 1u);
    }
    return 0u;
}

INTERNAL void render_one_frame(int16_t *out_l, int16_t *out_r) {
    int32_t mix_l = 0;
    int32_t mix_r = 0;
    DWORD i;
    DWORD ch_idx;

    /* Update LFO counters (AM and VIB). */
    g_lfo_am_cnt = (g_lfo_am_cnt + 1u) & 0x3FFFFu;
    g_lfo_vib_cnt = (g_lfo_vib_cnt + 1u) & 0x1FFFBu;
    {
        DWORD am_phase = (g_lfo_am_cnt >> 8) & 0xFFu;
        DWORD tri = (am_phase < 128u) ? am_phase : (255u - am_phase);
        g_am_val = g_am_depth ? (tri >> 2) : (tri >> 4);
    }

    /* Advance envelope generator timer. */
    g_eg_timer++;
    for (i = 0u; i < OPL3_NUM_OPERATORS; i++) {
        step_envelope_op(i);
    }

    for (ch_idx = 0u; ch_idx < OPL3_NUM_CHANNELS; ch_idx++) {
        OplChannel *ch = &g_ch[ch_idx];
        int32_t ch_out = 0;
        BYTE pan_l;
        BYTE pan_r;

        if (ch_is_4op_secondary(ch_idx) != 0u) {
            continue;
        }

        if (ch_is_4op_primary(ch_idx) != 0u) {
            OplChannel *ch2 = &g_ch[ch_idx + 3u];
            DWORD op0 = op_global_for_ch(ch_idx, 0u);
            DWORD op1 = op_global_for_ch(ch_idx, 1u);
            DWORD op2 = op_global_for_ch(ch_idx + 3u, 0u);
            DWORD op3 = op_global_for_ch(ch_idx + 3u, 1u);
            BYTE alg = (BYTE)((ch->cnt << 1) | ch2->cnt);
            int16_t s0 = eval_operator(op0, ch, 0, 1u, ch->fb);
            int16_t s1, s2, s3;
            switch (alg) {
            case 0u: /* FM-FM: op0 -> op1 -> op2 -> op3 */
                s1 = eval_operator(op1, ch, (int32_t)s0 >> 1, 0u, 0u);
                s2 = eval_operator(op2, ch2, (int32_t)s1 >> 1, 0u, 0u);
                s3 = eval_operator(op3, ch2, (int32_t)s2 >> 1, 0u, 0u);
                ch_out = s3;
                break;
            case 1u: /* ADD-FM: op0 + (op1 -> op2 -> op3) */
                s1 = eval_operator(op1, ch, 0, 0u, 0u);
                s2 = eval_operator(op2, ch2, (int32_t)s1 >> 1, 0u, 0u);
                s3 = eval_operator(op3, ch2, (int32_t)s2 >> 1, 0u, 0u);
                ch_out = (int32_t)s0 + (int32_t)s3;
                break;
            case 2u: /* FM-ADD: (op0 -> op1) + (op2 -> op3) */
                s1 = eval_operator(op1, ch, (int32_t)s0 >> 1, 0u, 0u);
                s2 = eval_operator(op2, ch2, 0, 0u, 0u);
                s3 = eval_operator(op3, ch2, (int32_t)s2 >> 1, 0u, 0u);
                ch_out = (int32_t)s1 + (int32_t)s3;
                break;
            default: /* 3: ADD-ADD: op0 + (op1 -> op2) + op3 */
                s1 = eval_operator(op1, ch, 0, 0u, 0u);
                s2 = eval_operator(op2, ch2, (int32_t)s1 >> 1, 0u, 0u);
                s3 = eval_operator(op3, ch2, 0, 0u, 0u);
                ch_out = (int32_t)s0 + (int32_t)s2 + (int32_t)s3;
                break;
            }
        } else {
            DWORD op0 = op_global_for_ch(ch_idx, 0u);
            DWORD op1 = op_global_for_ch(ch_idx, 1u);
            int16_t s0 = eval_operator(op0, ch, 0, 1u, ch->fb);
            if (ch->cnt != 0u) {
                /* Additive mode: op0 + op1 */
                int16_t s1 = eval_operator(op1, ch, 0, 0u, 0u);
                ch_out = (int32_t)s0 + (int32_t)s1;
            } else {
                /* FM mode: op0 -> op1 */
                int16_t s1 = eval_operator(op1, ch, (int32_t)s0 >> 1, 0u, 0u);
                ch_out = s1;
            }
        }

        if (g_new_mode != 0u) {
            pan_l = ch->cha;
            pan_r = ch->chb;
        } else {
            pan_l = 1u;
            pan_r = 1u;
        }
        if (pan_l != 0u) {
            mix_l += ch_out;
        }
        if (pan_r != 0u) {
            mix_r += ch_out;
        }
    }

    /* Scale and saturate to signed 16-bit PCM. */
    mix_l <<= 1;
    mix_r <<= 1;
    if (mix_l > 32767) {
        mix_l = 32767;
    } else if (mix_l < -32768) {
        mix_l = -32768;
    }
    if (mix_r > 32767) {
        mix_r = 32767;
    } else if (mix_r < -32768) {
        mix_r = -32768;
    }

    *out_l = (int16_t)mix_l;
    *out_r = (int16_t)mix_r;
    g_frames_rendered++;
}

/* ---- Exported API ---- */

WASM_EXPORT DWORD opl3_module_version(void) {
    return OPL3_MODULE_VERSION;
}

WASM_EXPORT void opl3_set_sample_rate(DWORD rate_hz) {
    if (rate_hz < 8000u) {
        rate_hz = 8000u;
    } else if (rate_hz > 192000u) {
        rate_hz = 192000u;
    }
    g_sample_rate_hz = rate_hz;
    g_phase_rate_scale = (DWORD)(((uint64_t)OPL3_NATIVE_RATE_HZ << 16) / (uint64_t)rate_hz);
}

WASM_EXPORT void opl3_reset(void) {
    DWORD i;
    g_index_lo = 0u;
    g_index_hi = 0u;
    zero_bytes(g_regs, sizeof(g_regs));

    g_wse = 0u;
    g_csm = 0u;
    g_nts = 0u;
    g_am_depth = 0u;
    g_vib_depth = 0u;
    g_rhythm_en = 0u;
    g_rhythm_bits = 0u;
    g_conn_4op = 0u;
    g_new_mode = 0u;

    g_t1_reload = 0u;
    g_t2_reload = 0u;
    g_t1_mask = 0u;
    g_t2_mask = 0u;
    g_t1_run = 0u;
    g_t2_run = 0u;
    g_status = 0u;
    g_t1_accum_us = 0u;
    g_t2_accum_us = 0u;
    g_t1_irq_count = 0u;
    g_t2_irq_count = 0u;
    recompute_timer_periods();

    g_eg_timer = 0u;
    g_eg_shift_cnt = 0u;
    g_lfo_am_cnt = 0u;
    g_lfo_vib_cnt = 0u;
    g_am_val = 0u;
    g_reg_write_count = 0u;
    g_frames_rendered = 0u;

    zero_bytes(g_ch, sizeof(g_ch));
    zero_bytes(g_op, sizeof(g_op));
    for (i = 0u; i < OPL3_NUM_OPERATORS; i++) {
        g_op[i].env_state = OPL_ENV_OFF;
        g_op[i].env_level = OPL_ENV_SILENCE;
        g_op[i].env_total = OPL_ENV_SILENCE;
    }
    for (i = 0u; i < OPL3_NUM_CHANNELS; i++) {
        g_ch[i].cha = 1u;
        g_ch[i].chb = 1u;
    }
    zero_bytes(g_pcm_buf, sizeof(g_pcm_buf));
}

WASM_EXPORT void opl3_init(WORD base_port, DWORD sample_rate_hz) {
    g_base_port = (base_port == 0u) ? OPL3_DEFAULT_BASE : base_port;
    opl3_set_sample_rate(sample_rate_hz == 0u ? OPL3_NATIVE_RATE_HZ : sample_rate_hz);
    opl3_reset();
}

WASM_EXPORT void opl3_port_write(WORD port, BYTE val) {
    WORD off = (WORD)(port - g_base_port);
    if (off == 0u) {
        g_index_lo = val;
    } else if (off == 1u) {
        apply_reg_write(0u, g_index_lo, val);
    } else if (off == 2u) {
        g_index_hi = val;
    } else if (off == 3u) {
        apply_reg_write(1u, g_index_hi, val);
    }
}

WASM_EXPORT BYTE opl3_port_read(WORD port) {
    WORD off = (WORD)(port - g_base_port);
    if (off == 0u) {
        return g_status;
    }
    if (off == 2u) {
        return 0x00u;
    }
    return 0xFFu;
}

WASM_EXPORT void opl3_write_reg(WORD reg, BYTE val) {
    DWORD bank = (reg >> 8) & 1u;
    apply_reg_write(bank, (BYTE)(reg & 0xFFu), val);
}

WASM_EXPORT BYTE opl3_read_reg(WORD reg) {
    DWORD bank = (reg >> 8) & 1u;
    return g_regs[bank][reg & 0xFFu];
}

WASM_EXPORT BYTE opl3_tick_timers(DWORD usec) {
    if (g_t1_run != 0u && g_t1_period_us > 0u) {
        g_t1_accum_us += usec;
        if (g_t1_accum_us >= g_t1_period_us) {
            g_t1_accum_us %= g_t1_period_us;
            g_t1_irq_count++;
            if (g_t1_mask == 0u) {
                g_status = (BYTE)(g_status | OPL3_STAT_T1);
            }
        }
    }
    if (g_t2_run != 0u && g_t2_period_us > 0u) {
        g_t2_accum_us += usec;
        if (g_t2_accum_us >= g_t2_period_us) {
            g_t2_accum_us %= g_t2_period_us;
            g_t2_irq_count++;
            if (g_t2_mask == 0u) {
                g_status = (BYTE)(g_status | OPL3_STAT_T2);
            }
        }
    }
    update_status_irq();
    return g_status;
}

/* Render one stereo frame and return packed (left_u16 | (right_u16 << 16)). */
WASM_EXPORT DWORD opl3_render_frame(void) {
    int16_t l = 0;
    int16_t r = 0;
    render_one_frame(&l, &r);
    return (DWORD)(uint16_t)l | ((DWORD)(uint16_t)r << 16);
}

/* Render up to OPL3_PCM_MAX_FRAMES stereo frames into static g_pcm_buf. */
WASM_EXPORT DWORD opl3_render_samples(DWORD frames) {
    DWORD i;
    if (frames > OPL3_PCM_MAX_FRAMES) {
        frames = OPL3_PCM_MAX_FRAMES;
    }
    for (i = 0u; i < frames; i++) {
        render_one_frame(&g_pcm_buf[i * 2u], &g_pcm_buf[i * 2u + 1u]);
    }
    return frames;
}

WASM_EXPORT uintptr_t opl3_pcm_ptr(void) {
    return (uintptr_t)g_pcm_buf;
}

WASM_EXPORT DWORD opl3_pcm_max_frames(void) {
    return OPL3_PCM_MAX_FRAMES;
}

/* Lookup table inspection exports. */
WASM_EXPORT DWORD opl3_logsin_lookup(DWORD idx) {
    return (DWORD)g_logsin_rom[idx & 0xFFu];
}

WASM_EXPORT DWORD opl3_exp_lookup(DWORD idx) {
    return (DWORD)g_exp_rom[idx & 0xFFu];
}

/* Channel and operator state inspection exports. */
WASM_EXPORT DWORD opl3_get_channel_fnum(BYTE ch_idx) {
    if (ch_idx >= OPL3_NUM_CHANNELS) {
        return 0u;
    }
    return (DWORD)g_ch[ch_idx].fnum;
}

WASM_EXPORT DWORD opl3_get_channel_block(BYTE ch_idx) {
    if (ch_idx >= OPL3_NUM_CHANNELS) {
        return 0u;
    }
    return (DWORD)g_ch[ch_idx].block;
}

WASM_EXPORT DWORD opl3_get_channel_kon(BYTE ch_idx) {
    if (ch_idx >= OPL3_NUM_CHANNELS) {
        return 0u;
    }
    return (DWORD)g_ch[ch_idx].kon;
}

WASM_EXPORT DWORD opl3_get_channel_fb_cnt(BYTE ch_idx) {
    if (ch_idx >= OPL3_NUM_CHANNELS) {
        return 0u;
    }
    return ((DWORD)g_ch[ch_idx].fb << 1) | (DWORD)g_ch[ch_idx].cnt;
}

WASM_EXPORT DWORD opl3_get_channel_pan(BYTE ch_idx) {
    if (ch_idx >= OPL3_NUM_CHANNELS) {
        return 0u;
    }
    return ((DWORD)g_ch[ch_idx].chd << 3) |
           ((DWORD)g_ch[ch_idx].chc << 2) |
           ((DWORD)g_ch[ch_idx].chb << 1) |
           (DWORD)g_ch[ch_idx].cha;
}

WASM_EXPORT DWORD opl3_get_op_env_state(BYTE op_idx) {
    if (op_idx >= OPL3_NUM_OPERATORS) {
        return OPL_ENV_OFF;
    }
    return (DWORD)g_op[op_idx].env_state;
}

WASM_EXPORT DWORD opl3_get_op_env_level(BYTE op_idx) {
    if (op_idx >= OPL3_NUM_OPERATORS) {
        return OPL_ENV_SILENCE;
    }
    return (DWORD)g_op[op_idx].env_level;
}

WASM_EXPORT DWORD opl3_get_op_params_packed(BYTE op_idx) {
    const OplOperator *op;
    if (op_idx >= OPL3_NUM_OPERATORS) {
        return 0u;
    }
    op = &g_op[op_idx];
    return ((DWORD)op->am << 31) |
           ((DWORD)op->vib << 30) |
           ((DWORD)op->egt << 29) |
           ((DWORD)op->ksr << 28) |
           ((DWORD)op->mult << 24) |
           ((DWORD)op->ksl << 22) |
           ((DWORD)op->tl << 16) |
           ((DWORD)op->ar << 12) |
           ((DWORD)op->dr << 8) |
           ((DWORD)op->sl << 4) |
           (DWORD)op->rr;
}

WASM_EXPORT DWORD opl3_get_op_ws(BYTE op_idx) {
    if (op_idx >= OPL3_NUM_OPERATORS) {
        return 0u;
    }
    return (DWORD)op_effective_ws(&g_op[op_idx]);
}

WASM_EXPORT DWORD opl3_get_new_mode(void) {
    return (DWORD)g_new_mode;
}

WASM_EXPORT DWORD opl3_get_conn_4op(void) {
    return (DWORD)g_conn_4op;
}

WASM_EXPORT DWORD opl3_get_status(void) {
    return (DWORD)g_status;
}

WASM_EXPORT DWORD opl3_get_base_port(void) {
    return (DWORD)g_base_port;
}

WASM_EXPORT DWORD opl3_get_sample_rate(void) {
    return g_sample_rate_hz;
}

WASM_EXPORT DWORD opl3_get_t1_irq_count(void) {
    return g_t1_irq_count;
}

WASM_EXPORT DWORD opl3_get_t2_irq_count(void) {
    return g_t2_irq_count;
}

WASM_EXPORT DWORD opl3_get_reg_write_count(void) {
    return g_reg_write_count;
}

WASM_EXPORT DWORD opl3_get_frames_rendered(void) {
    return g_frames_rendered;
}
