/*
 * Standalone freestanding wasm32 Creative Sound Blaster 16 (SB16) DSP v4.05
 * and CT1745 Mixer register/command state machine.
 *
 * Specifications and origins:
 *   - Creative Labs Sound Blaster Series Hardware Programming Guide (2nd Ed.):
 *       DSP v4.05 (CT1741) I/O port map (default base 0x220..0x22F):
 *         +0x04  Mixer Address (Index) Register (RW)
 *         +0x05  Mixer Data Register (RW)
 *         +0x06  DSP Reset Register (WO)
 *         +0x0A  DSP Read Data Register (RO)
 *         +0x0C  DSP Write Data / Command (WO), Write-Buffer Status (RO)
 *         +0x0E  DSP Read-Buffer Status (RO), 8-bit IRQ Ack (on read)
 *         +0x0F  16-bit IRQ Ack (RO)
 *       Commands:
 *         0x10   Direct 8-bit DAC output
 *         0x14   8-bit single-cycle DMA DAC output
 *         0x16   2-bit ADPCM single-cycle DMA output
 *         0x17   2-bit ADPCM single-cycle DMA output (with reference)
 *         0x1C   8-bit auto-init DMA DAC output
 *         0x20   Direct 8-bit ADC input
 *         0x24   8-bit single-cycle DMA ADC input
 *         0x2C   8-bit auto-init DMA ADC input
 *         0x40   Set Time Constant (1 byte)
 *         0x41   Set Output Sample Rate (2 bytes, big-endian Hz)
 *         0x42   Set Input Sample Rate (2 bytes, big-endian Hz)
 *         0x48   Set DMA Block Transfer Size (2 bytes, little-endian, len+1)
 *         0x80   Pause DAC for duration (2 bytes, little-endian, len+1)
 *         0x90   High-speed 8-bit auto-init DMA DAC output
 *         0x91   High-speed 8-bit single-cycle DMA DAC output
 *         0xB0..0xBF  SB16 16-bit generic DMA command (3 bytes: mode, lo, hi)
 *         0xC0..0xCF  SB16 8-bit generic DMA command (3 bytes: mode, lo, hi)
 *         0xD0   Pause 8-bit DMA
 *         0xD1   Turn speaker ON
 *         0xD3   Turn speaker OFF
 *         0xD4   Continue 8-bit DMA
 *         0xD5   Pause 16-bit DMA
 *         0xD6   Continue 16-bit DMA
 *         0xD8   Get speaker status (0xFF on, 0x00 off)
 *         0xD9   Exit 16-bit auto-init DMA
 *         0xDA   Exit 8-bit auto-init DMA
 *         0xE0   DSP identification (returns ~param)
 *         0xE1   Get DSP version (returns 0x04, 0x05)
 *         0xE2   DMA identification LFSR update
 *         0xE3   Copyright string
 *         0xE4   Write test register
 *         0xE8   Read test register
 *         0xF2   Trigger 8-bit IRQ
 *         0xF3   Trigger 16-bit IRQ
 *   - CT1745 Mixer registers:
 *       0x00 Reset, 0x04/0x32-0x33 Voice, 0x0A/0x3A Mic, 0x0C Input Filter,
 *       0x0E Output Filter, 0x22/0x30-0x31 Master, 0x26/0x34-0x35 MIDI,
 *       0x28/0x36-0x37 CD, 0x2E/0x38-0x39 Line, 0x3B PC Speaker,
 *       0x3C Output Switch, 0x3D-0x3E Input Switch, 0x3F-0x42 Gains,
 *       0x43 Mic AGC, 0x44-0x47 Treble/Bass,
 *       0x80 IRQ Select, 0x81 DMA Select, 0x82 IRQ Status.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static state only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;

/* ---- Module constants ---- */

#define SB16_MODULE_VERSION         0x00040501u
#define SB16_DSP_VERSION_MAJOR      4u
#define SB16_DSP_VERSION_MINOR      5u

#define SB16_DEFAULT_BASE           0x220u
#define SB16_PORT_MIXER_ADDR        0x04u
#define SB16_PORT_MIXER_DATA        0x05u
#define SB16_PORT_DSP_RESET         0x06u
#define SB16_PORT_DSP_READ          0x0Au
#define SB16_PORT_DSP_WRITE         0x0Cu
#define SB16_PORT_DSP_READ_STATUS   0x0Eu
#define SB16_PORT_DSP_IRQ16_ACK     0x0Fu

#define SB16_READ_FIFO_SIZE         64u
#define SB16_CMD_PARAM_MAX          4u

#define SB16_DEFAULT_RATE_HZ        22050u
#define SB16_DEFAULT_TC             211u    /* 256 - 1000000/22050 ~= 210.65 */
#define SB16_MIN_RATE_HZ            4000u
#define SB16_MAX_RATE_HZ            45454u

/* Mixer registers */
#define SB16_MIX_RESET              0x00u
#define SB16_MIX_PRO_VOICE          0x04u
#define SB16_MIX_PRO_MIC            0x0Au
#define SB16_MIX_PRO_INPUT          0x0Cu
#define SB16_MIX_PRO_OUTPUT         0x0Eu
#define SB16_MIX_PRO_MASTER         0x22u
#define SB16_MIX_PRO_MIDI           0x26u
#define SB16_MIX_PRO_CD             0x28u
#define SB16_MIX_PRO_LINE           0x2Eu

#define SB16_MIX_MASTER_L           0x30u
#define SB16_MIX_MASTER_R           0x31u
#define SB16_MIX_VOICE_L            0x32u
#define SB16_MIX_VOICE_R            0x33u
#define SB16_MIX_MIDI_L             0x34u
#define SB16_MIX_MIDI_R             0x35u
#define SB16_MIX_CD_L               0x36u
#define SB16_MIX_CD_R               0x37u
#define SB16_MIX_LINE_L             0x38u
#define SB16_MIX_LINE_R             0x39u
#define SB16_MIX_MIC                0x3Au
#define SB16_MIX_PCSPK              0x3Bu
#define SB16_MIX_OUT_SW             0x3Cu
#define SB16_MIX_IN_SW_L            0x3Du
#define SB16_MIX_IN_SW_R            0x3Eu
#define SB16_MIX_IN_GAIN_L          0x3Fu
#define SB16_MIX_IN_GAIN_R          0x40u
#define SB16_MIX_OUT_GAIN_L         0x41u
#define SB16_MIX_OUT_GAIN_R         0x42u
#define SB16_MIX_MIC_AGC            0x43u
#define SB16_MIX_TREBLE_L           0x44u
#define SB16_MIX_TREBLE_R           0x45u
#define SB16_MIX_BASS_L             0x46u
#define SB16_MIX_BASS_R             0x47u

#define SB16_MIX_IRQ_SELECT         0x80u
#define SB16_MIX_DMA_SELECT         0x81u
#define SB16_MIX_IRQ_STATUS         0x82u

/* IRQ status bits (mixer 0x82) */
#define SB16_IRQ_STAT_8BIT          0x01u
#define SB16_IRQ_STAT_16BIT         0x02u
#define SB16_IRQ_STAT_MPU           0x04u

/* DMA mode flags */
#define SB16_MODE_SIGNED            0x10u
#define SB16_MODE_STEREO            0x20u

/* Active channel state flags returned by sb16_get_dma_flags */
#define SB16_FLAG_ACTIVE            0x01u
#define SB16_FLAG_PAUSED            0x02u
#define SB16_FLAG_16BIT             0x04u
#define SB16_FLAG_AUTO_INIT         0x08u
#define SB16_FLAG_STEREO            0x10u
#define SB16_FLAG_SIGNED            0x20u
#define SB16_FLAG_RECORD            0x40u
#define SB16_FLAG_SPEAKER_ON        0x80u
#define SB16_FLAG_AUTO_EXIT         0x100u
#define SB16_FLAG_FIFO              0x200u
#define SB16_FLAG_HIGH_SPEED        0x400u

typedef struct {
    WORD base_port;

    /* Reset handshake */
    BYTE reset_line;
    BYTE reset_pending;

    /* Read FIFO (DSP -> host via 0x22A) */
    BYTE read_fifo[SB16_READ_FIFO_SIZE];
    BYTE read_head;
    BYTE read_tail;
    BYTE read_count;

    /* Command state machine */
    BYTE cmd_active;
    BYTE cmd_byte;
    BYTE cmd_params[SB16_CMD_PARAM_MAX];
    BYTE cmd_param_len;
    BYTE cmd_param_need;

    /* Hardware state */
    BYTE speaker_on;
    BYTE test_reg;
    BYTE time_constant;
    BYTE last_direct_dac;
    BYTE dma_id_byte;
    BYTE dma_id_shift;

    DWORD output_rate_hz;
    DWORD input_rate_hz;

    /* Shared DMA block size set by command 0x48 (len + 1) */
    DWORD dma_block_size;

    /* 8-bit DMA channel state */
    BYTE dma8_active;
    BYTE dma8_paused;
    BYTE dma8_auto_init;
    BYTE dma8_auto_exit;
    BYTE dma8_stereo;
    BYTE dma8_signed;
    BYTE dma8_record;
    BYTE dma8_fifo;
    BYTE dma8_high_speed;
    DWORD dma8_block_len;
    DWORD dma8_remaining;

    /* 16-bit DMA channel state */
    BYTE dma16_active;
    BYTE dma16_paused;
    BYTE dma16_auto_init;
    BYTE dma16_auto_exit;
    BYTE dma16_stereo;
    BYTE dma16_signed;
    BYTE dma16_record;
    BYTE dma16_fifo;
    DWORD dma16_block_len;
    DWORD dma16_remaining;

    /* Silence timer (command 0x80) */
    BYTE silence_active;
    DWORD silence_remaining;

    /* Telemetry counters */
    DWORD cmd_count;
    DWORD irq8_count;
    DWORD irq16_count;
    DWORD dma8_blocks_done;
    DWORD dma16_blocks_done;

    /* CT1745 Mixer */
    BYTE mixer_index;
    BYTE mixer[256];
} sb16_state_t;

static sb16_state_t g_sb16;

static const char g_sb16_copyright[] =
    "COPYRIGHT (C) CREATIVE TECHNOLOGY LTD, 1992.";

/* ---- Internal helpers (no libc imports) ---- */

INTERNAL void sb16_zero_bytes(volatile BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void sb16_fifo_clear(void) {
    g_sb16.read_head = 0u;
    g_sb16.read_tail = 0u;
    g_sb16.read_count = 0u;
}

INTERNAL void sb16_fifo_push(BYTE val) {
    if (g_sb16.read_count >= SB16_READ_FIFO_SIZE) {
        return;
    }
    g_sb16.read_fifo[g_sb16.read_tail] = val;
    g_sb16.read_tail = (BYTE)((g_sb16.read_tail + 1u) % SB16_READ_FIFO_SIZE);
    g_sb16.read_count++;
}

INTERNAL BYTE sb16_fifo_pop(void) {
    BYTE val;
    if (g_sb16.read_count == 0u) {
        return 0xAAu;
    }
    val = g_sb16.read_fifo[g_sb16.read_head];
    g_sb16.read_head = (BYTE)((g_sb16.read_head + 1u) % SB16_READ_FIFO_SIZE);
    g_sb16.read_count--;
    return val;
}

INTERNAL DWORD sb16_clamp_rate(DWORD hz) {
    if (hz < SB16_MIN_RATE_HZ) {
        return SB16_MIN_RATE_HZ;
    }
    if (hz > SB16_MAX_RATE_HZ) {
        return SB16_MAX_RATE_HZ;
    }
    return hz;
}

INTERNAL DWORD sb16_tc_to_hz(BYTE tc) {
    DWORD denom = 256u - (DWORD)tc;
    if (denom == 0u) {
        denom = 1u;
    }
    return sb16_clamp_rate(1000000u / denom);
}

INTERNAL BYTE sb16_hz_to_tc(DWORD hz) {
    DWORD clamped = sb16_clamp_rate(hz);
    DWORD sub = 1000000u / clamped;
    if (sub >= 256u) {
        return 0u;
    }
    return (BYTE)(256u - sub);
}

INTERNAL void sb16_raise_irq8(void) {
    g_sb16.mixer[SB16_MIX_IRQ_STATUS] |= SB16_IRQ_STAT_8BIT;
    g_sb16.irq8_count++;
}

INTERNAL void sb16_raise_irq16(void) {
    g_sb16.mixer[SB16_MIX_IRQ_STATUS] |= SB16_IRQ_STAT_16BIT;
    g_sb16.irq16_count++;
}

INTERNAL void sb16_sync_pro_from_sb16(BYTE pro_reg, BYTE l_reg, BYTE r_reg) {
    BYTE l4 = (BYTE)(g_sb16.mixer[l_reg] >> 4);
    BYTE r4 = (BYTE)(g_sb16.mixer[r_reg] >> 4);
    g_sb16.mixer[pro_reg] = (BYTE)((l4 << 4) | (r4 & 0x0Fu));
}

INTERNAL void sb16_sync_sb16_from_pro(BYTE pro_val, BYTE l_reg, BYTE r_reg) {
    BYTE l5 = (BYTE)(((pro_val >> 4) & 0x0Fu) << 1);
    BYTE r5 = (BYTE)((pro_val & 0x0Fu) << 1);
    /* Promote full-scale 0x0F -> 0x1F (31) to match CT1745 5-bit mapping. */
    if (((pro_val >> 4) & 0x0Fu) == 0x0Fu) {
        l5 = 0x1Fu;
    }
    if ((pro_val & 0x0Fu) == 0x0Fu) {
        r5 = 0x1Fu;
    }
    g_sb16.mixer[l_reg] = (BYTE)(l5 << 3);
    g_sb16.mixer[r_reg] = (BYTE)(r5 << 3);
}

INTERNAL void sb16_mixer_reset_defaults(void) {
    BYTE saved_irq = g_sb16.mixer[SB16_MIX_IRQ_SELECT];
    BYTE saved_dma = g_sb16.mixer[SB16_MIX_DMA_SELECT];
    sb16_zero_bytes(g_sb16.mixer, 256u);

    /* CT1745 power-on defaults (5-bit volumes in bits 7:3). */
    g_sb16.mixer[SB16_MIX_MASTER_L] = 0xC0u;
    g_sb16.mixer[SB16_MIX_MASTER_R] = 0xC0u;
    g_sb16.mixer[SB16_MIX_VOICE_L]  = 0xC0u;
    g_sb16.mixer[SB16_MIX_VOICE_R]  = 0xC0u;
    g_sb16.mixer[SB16_MIX_MIDI_L]   = 0xC0u;
    g_sb16.mixer[SB16_MIX_MIDI_R]   = 0xC0u;
    g_sb16.mixer[SB16_MIX_CD_L]     = 0x00u;
    g_sb16.mixer[SB16_MIX_CD_R]     = 0x00u;
    g_sb16.mixer[SB16_MIX_LINE_L]   = 0x00u;
    g_sb16.mixer[SB16_MIX_LINE_R]   = 0x00u;
    g_sb16.mixer[SB16_MIX_MIC]      = 0x00u;
    g_sb16.mixer[SB16_MIX_PCSPK]    = 0x00u;
    g_sb16.mixer[SB16_MIX_OUT_SW]   = 0x1Fu;
    g_sb16.mixer[SB16_MIX_IN_SW_L]  = 0x15u;
    g_sb16.mixer[SB16_MIX_IN_SW_R]  = 0x0Bu;
    g_sb16.mixer[SB16_MIX_TREBLE_L] = 0x80u;
    g_sb16.mixer[SB16_MIX_TREBLE_R] = 0x80u;
    g_sb16.mixer[SB16_MIX_BASS_L]   = 0x80u;
    g_sb16.mixer[SB16_MIX_BASS_R]   = 0x80u;

    sb16_sync_pro_from_sb16(SB16_MIX_PRO_MASTER, SB16_MIX_MASTER_L, SB16_MIX_MASTER_R);
    sb16_sync_pro_from_sb16(SB16_MIX_PRO_VOICE,  SB16_MIX_VOICE_L,  SB16_MIX_VOICE_R);
    sb16_sync_pro_from_sb16(SB16_MIX_PRO_MIDI,   SB16_MIX_MIDI_L,   SB16_MIX_MIDI_R);
    sb16_sync_pro_from_sb16(SB16_MIX_PRO_CD,     SB16_MIX_CD_L,     SB16_MIX_CD_R);
    sb16_sync_pro_from_sb16(SB16_MIX_PRO_LINE,   SB16_MIX_LINE_L,   SB16_MIX_LINE_R);

    g_sb16.mixer[SB16_MIX_IRQ_SELECT] = (saved_irq != 0u) ? saved_irq : 0x02u; /* IRQ 5 */
    g_sb16.mixer[SB16_MIX_DMA_SELECT] = (saved_dma != 0u) ? saved_dma : 0x22u; /* DMA 1 & 5 */
    g_sb16.mixer[SB16_MIX_IRQ_STATUS] = 0x00u;
}

INTERNAL void sb16_dsp_reset_state(void) {
    sb16_fifo_clear();

    g_sb16.cmd_active = 0u;
    g_sb16.cmd_byte = 0u;
    g_sb16.cmd_param_len = 0u;
    g_sb16.cmd_param_need = 0u;

    g_sb16.speaker_on = 0u;
    g_sb16.time_constant = SB16_DEFAULT_TC;
    g_sb16.output_rate_hz = SB16_DEFAULT_RATE_HZ;
    g_sb16.input_rate_hz = SB16_DEFAULT_RATE_HZ;
    g_sb16.dma_block_size = 0x0800u;

    g_sb16.dma8_active = 0u;
    g_sb16.dma8_paused = 0u;
    g_sb16.dma8_auto_init = 0u;
    g_sb16.dma8_auto_exit = 0u;
    g_sb16.dma8_stereo = 0u;
    g_sb16.dma8_signed = 0u;
    g_sb16.dma8_record = 0u;
    g_sb16.dma8_fifo = 0u;
    g_sb16.dma8_high_speed = 0u;
    g_sb16.dma8_block_len = 0u;
    g_sb16.dma8_remaining = 0u;

    g_sb16.dma16_active = 0u;
    g_sb16.dma16_paused = 0u;
    g_sb16.dma16_auto_init = 0u;
    g_sb16.dma16_auto_exit = 0u;
    g_sb16.dma16_stereo = 0u;
    g_sb16.dma16_signed = 0u;
    g_sb16.dma16_record = 0u;
    g_sb16.dma16_fifo = 0u;
    g_sb16.dma16_block_len = 0u;
    g_sb16.dma16_remaining = 0u;

    g_sb16.silence_active = 0u;
    g_sb16.silence_remaining = 0u;

    g_sb16.dma_id_byte = 0xAAu;
    g_sb16.dma_id_shift = 0x96u;

    /* DSP reset clears pending 8-bit and 16-bit IRQ status flags. */
    g_sb16.mixer[SB16_MIX_IRQ_STATUS] &=
        (BYTE)~(SB16_IRQ_STAT_8BIT | SB16_IRQ_STAT_16BIT);
}

INTERNAL void sb16_start_dma8(DWORD count, BYTE auto_init, BYTE stereo,
                              BYTE is_signed, BYTE record, BYTE fifo,
                              BYTE high_speed) {
    if (count == 0u) {
        count = 1u;
    }
    g_sb16.dma8_active = 1u;
    g_sb16.dma8_paused = 0u;
    g_sb16.dma8_auto_init = auto_init;
    g_sb16.dma8_auto_exit = 0u;
    g_sb16.dma8_stereo = stereo;
    g_sb16.dma8_signed = is_signed;
    g_sb16.dma8_record = record;
    g_sb16.dma8_fifo = fifo;
    g_sb16.dma8_high_speed = high_speed;
    g_sb16.dma8_block_len = count;
    g_sb16.dma8_remaining = count;
    g_sb16.silence_active = 0u;
}

INTERNAL void sb16_start_dma16(DWORD count, BYTE auto_init, BYTE stereo,
                               BYTE is_signed, BYTE record, BYTE fifo) {
    if (count == 0u) {
        count = 1u;
    }
    g_sb16.dma16_active = 1u;
    g_sb16.dma16_paused = 0u;
    g_sb16.dma16_auto_init = auto_init;
    g_sb16.dma16_auto_exit = 0u;
    g_sb16.dma16_stereo = stereo;
    g_sb16.dma16_signed = is_signed;
    g_sb16.dma16_record = record;
    g_sb16.dma16_fifo = fifo;
    g_sb16.dma16_block_len = count;
    g_sb16.dma16_remaining = count;
    g_sb16.silence_active = 0u;
}

INTERNAL BYTE sb16_cmd_param_count(BYTE cmd) {
    if (cmd >= 0xB0u && cmd <= 0xCFu) {
        return 3u;
    }
    switch (cmd) {
        case 0x10u: /* Direct DAC 8-bit */
        case 0x40u: /* Set Time Constant */
        case 0xE0u: /* DSP Identification */
        case 0xE2u: /* DMA Identification */
        case 0xE4u: /* Write Test Register */
            return 1u;
        case 0x14u: /* 8-bit single-cycle DMA output */
        case 0x16u: /* 2-bit ADPCM single-cycle DMA output */
        case 0x17u: /* 2-bit ADPCM with ref byte */
        case 0x24u: /* 8-bit single-cycle DMA input */
        case 0x41u: /* Set Output Sample Rate (BE) */
        case 0x42u: /* Set Input Sample Rate (BE) */
        case 0x48u: /* Set DMA Block Size (LE) */
        case 0x80u: /* Silence DAC (LE) */
            return 2u;
        default:
            return 0u;
    }
}

INTERNAL void sb16_exec_command(BYTE cmd, const BYTE *p) {
    DWORD len;
    DWORD rate;
    DWORD i;

    g_sb16.cmd_count++;

    if (cmd >= 0xB0u && cmd <= 0xCFu) {
        BYTE is_8bit = (BYTE)((cmd & 0xF0u) == 0xC0u);
        BYTE is_record = (BYTE)((cmd & 0x08u) != 0u);
        BYTE is_auto = (BYTE)((cmd & 0x04u) != 0u);
        BYTE is_fifo = (BYTE)((cmd & 0x02u) != 0u);
        BYTE mode = p[0];
        BYTE is_stereo = (BYTE)((mode & SB16_MODE_STEREO) != 0u);
        BYTE is_signed = (BYTE)((mode & SB16_MODE_SIGNED) != 0u);
        len = (DWORD)((WORD)p[1] | ((WORD)p[2] << 8)) + 1u;

        if (is_8bit) {
            sb16_start_dma8(len, is_auto, is_stereo, is_signed,
                            is_record, is_fifo, 0u);
        } else {
            sb16_start_dma16(len, is_auto, is_stereo, is_signed,
                             is_record, is_fifo);
        }
        return;
    }

    switch (cmd) {
        case 0x10u: /* Direct 8-bit DAC */
            g_sb16.last_direct_dac = p[0];
            break;

        case 0x14u: /* 8-bit single-cycle DMA output */
        case 0x16u: /* 2-bit ADPCM single-cycle DMA output */
        case 0x17u: /* 2-bit ADPCM single-cycle DMA output (with ref) */
            len = (DWORD)((WORD)p[0] | ((WORD)p[1] << 8)) + 1u;
            sb16_start_dma8(len, 0u, 0u, 0u, 0u, 0u, 0u);
            break;

        case 0x1Cu: /* 8-bit auto-init DMA output */
            sb16_start_dma8(g_sb16.dma_block_size, 1u, 0u, 0u, 0u, 0u, 0u);
            break;

        case 0x20u: /* Direct 8-bit ADC input (0x80 silence when no mic) */
            sb16_fifo_clear();
            sb16_fifo_push(0x80u);
            break;

        case 0x24u: /* 8-bit single-cycle DMA input */
            len = (DWORD)((WORD)p[0] | ((WORD)p[1] << 8)) + 1u;
            sb16_start_dma8(len, 0u, 0u, 0u, 1u, 0u, 0u);
            break;

        case 0x2Cu: /* 8-bit auto-init DMA input */
            sb16_start_dma8(g_sb16.dma_block_size, 1u, 0u, 0u, 1u, 0u, 0u);
            break;

        case 0x40u: /* Set Time Constant */
            g_sb16.time_constant = p[0];
            rate = sb16_tc_to_hz(p[0]);
            g_sb16.output_rate_hz = rate;
            g_sb16.input_rate_hz = rate;
            break;

        case 0x41u: /* Set Output Sample Rate (big-endian) */
            rate = (DWORD)(((WORD)p[0] << 8) | (WORD)p[1]);
            g_sb16.output_rate_hz = sb16_clamp_rate(rate);
            g_sb16.time_constant = sb16_hz_to_tc(g_sb16.output_rate_hz);
            break;

        case 0x42u: /* Set Input Sample Rate (big-endian) */
            rate = (DWORD)(((WORD)p[0] << 8) | (WORD)p[1]);
            g_sb16.input_rate_hz = sb16_clamp_rate(rate);
            break;

        case 0x48u: /* Set DMA Block Transfer Size */
            g_sb16.dma_block_size = (DWORD)((WORD)p[0] | ((WORD)p[1] << 8)) + 1u;
            break;

        case 0x80u: /* Silence DAC */
            len = (DWORD)((WORD)p[0] | ((WORD)p[1] << 8)) + 1u;
            g_sb16.silence_active = 1u;
            g_sb16.silence_remaining = len;
            break;

        case 0x90u: /* High-speed 8-bit auto-init DMA output */
            sb16_start_dma8(g_sb16.dma_block_size, 1u, 0u, 0u, 0u, 0u, 1u);
            break;

        case 0x91u: /* High-speed 8-bit single-cycle DMA output */
            sb16_start_dma8(g_sb16.dma_block_size, 0u, 0u, 0u, 0u, 0u, 1u);
            break;

        case 0xD0u: /* Pause 8-bit DMA */
            g_sb16.dma8_paused = 1u;
            break;

        case 0xD1u: /* Speaker ON */
            g_sb16.speaker_on = 1u;
            break;

        case 0xD3u: /* Speaker OFF */
            g_sb16.speaker_on = 0u;
            break;

        case 0xD4u: /* Continue 8-bit DMA */
            g_sb16.dma8_paused = 0u;
            break;

        case 0xD5u: /* Pause 16-bit DMA */
            g_sb16.dma16_paused = 1u;
            break;

        case 0xD6u: /* Continue 16-bit DMA */
            g_sb16.dma16_paused = 0u;
            break;

        case 0xD8u: /* Get Speaker Status */
            sb16_fifo_clear();
            sb16_fifo_push(g_sb16.speaker_on ? 0xFFu : 0x00u);
            break;

        case 0xD9u: /* Exit 16-bit auto-init DMA */
            g_sb16.dma16_auto_exit = 1u;
            break;

        case 0xDAu: /* Exit 8-bit auto-init DMA */
            g_sb16.dma8_auto_exit = 1u;
            break;

        case 0xE0u: /* DSP Identification */
            sb16_fifo_clear();
            sb16_fifo_push((BYTE)(~p[0]));
            break;

        case 0xE1u: /* Get DSP Version (v4.05) */
            sb16_fifo_clear();
            sb16_fifo_push(SB16_DSP_VERSION_MAJOR);
            sb16_fifo_push(SB16_DSP_VERSION_MINOR);
            break;

        case 0xE2u: /* DMA Identification (CT1741) */
            for (i = 0u; i < 8u; i++) {
                if ((p[0] >> i) & 1u) {
                    g_sb16.dma_id_byte =
                        (BYTE)(g_sb16.dma_id_byte + (BYTE)(g_sb16.dma_id_shift << i));
                }
            }
            g_sb16.dma_id_shift = (BYTE)(g_sb16.dma_id_shift + 0x20u);
            break;

        case 0xE3u: /* Copyright String */
            sb16_fifo_clear();
            for (i = 0u; g_sb16_copyright[i] != '\0'; i++) {
                sb16_fifo_push((BYTE)g_sb16_copyright[i]);
            }
            sb16_fifo_push(0u);
            break;

        case 0xE4u: /* Write Test Register */
            g_sb16.test_reg = p[0];
            break;

        case 0xE8u: /* Read Test Register */
            sb16_fifo_clear();
            sb16_fifo_push(g_sb16.test_reg);
            break;

        case 0xF2u: /* Trigger 8-bit IRQ */
            sb16_raise_irq8();
            break;

        case 0xF3u: /* Trigger 16-bit IRQ */
            sb16_raise_irq16();
            break;

        default:
            break;
    }
}

INTERNAL void sb16_mixer_write(BYTE reg, BYTE val) {
    switch (reg) {
        case SB16_MIX_RESET:
            sb16_mixer_reset_defaults();
            break;

        case SB16_MIX_PRO_MASTER:
            g_sb16.mixer[SB16_MIX_PRO_MASTER] = val;
            sb16_sync_sb16_from_pro(val, SB16_MIX_MASTER_L, SB16_MIX_MASTER_R);
            break;

        case SB16_MIX_PRO_VOICE:
            g_sb16.mixer[SB16_MIX_PRO_VOICE] = val;
            sb16_sync_sb16_from_pro(val, SB16_MIX_VOICE_L, SB16_MIX_VOICE_R);
            break;

        case SB16_MIX_PRO_MIDI:
            g_sb16.mixer[SB16_MIX_PRO_MIDI] = val;
            sb16_sync_sb16_from_pro(val, SB16_MIX_MIDI_L, SB16_MIX_MIDI_R);
            break;

        case SB16_MIX_PRO_CD:
            g_sb16.mixer[SB16_MIX_PRO_CD] = val;
            sb16_sync_sb16_from_pro(val, SB16_MIX_CD_L, SB16_MIX_CD_R);
            break;

        case SB16_MIX_PRO_LINE:
            g_sb16.mixer[SB16_MIX_PRO_LINE] = val;
            sb16_sync_sb16_from_pro(val, SB16_MIX_LINE_L, SB16_MIX_LINE_R);
            break;

        case SB16_MIX_MASTER_L:
        case SB16_MIX_MASTER_R:
            g_sb16.mixer[reg] = (BYTE)(val & 0xF8u);
            sb16_sync_pro_from_sb16(SB16_MIX_PRO_MASTER, SB16_MIX_MASTER_L, SB16_MIX_MASTER_R);
            break;

        case SB16_MIX_VOICE_L:
        case SB16_MIX_VOICE_R:
            g_sb16.mixer[reg] = (BYTE)(val & 0xF8u);
            sb16_sync_pro_from_sb16(SB16_MIX_PRO_VOICE, SB16_MIX_VOICE_L, SB16_MIX_VOICE_R);
            break;

        case SB16_MIX_MIDI_L:
        case SB16_MIX_MIDI_R:
            g_sb16.mixer[reg] = (BYTE)(val & 0xF8u);
            sb16_sync_pro_from_sb16(SB16_MIX_PRO_MIDI, SB16_MIX_MIDI_L, SB16_MIX_MIDI_R);
            break;

        case SB16_MIX_CD_L:
        case SB16_MIX_CD_R:
            g_sb16.mixer[reg] = (BYTE)(val & 0xF8u);
            sb16_sync_pro_from_sb16(SB16_MIX_PRO_CD, SB16_MIX_CD_L, SB16_MIX_CD_R);
            break;

        case SB16_MIX_LINE_L:
        case SB16_MIX_LINE_R:
            g_sb16.mixer[reg] = (BYTE)(val & 0xF8u);
            sb16_sync_pro_from_sb16(SB16_MIX_PRO_LINE, SB16_MIX_LINE_L, SB16_MIX_LINE_R);
            break;

        case SB16_MIX_MIC:
            g_sb16.mixer[reg] = (BYTE)(val & 0xF8u);
            break;

        case SB16_MIX_PCSPK:
        case SB16_MIX_IN_GAIN_L:
        case SB16_MIX_IN_GAIN_R:
        case SB16_MIX_OUT_GAIN_L:
        case SB16_MIX_OUT_GAIN_R:
            g_sb16.mixer[reg] = (BYTE)(val & 0xC0u);
            break;

        case SB16_MIX_TREBLE_L:
        case SB16_MIX_TREBLE_R:
        case SB16_MIX_BASS_L:
        case SB16_MIX_BASS_R:
            g_sb16.mixer[reg] = (BYTE)(val & 0xF0u);
            break;

        case SB16_MIX_IRQ_SELECT:
            g_sb16.mixer[SB16_MIX_IRQ_SELECT] = (BYTE)(val & 0x0Fu);
            break;

        case SB16_MIX_DMA_SELECT:
            g_sb16.mixer[SB16_MIX_DMA_SELECT] = (BYTE)(val & 0xEBu);
            break;

        case SB16_MIX_IRQ_STATUS:
            /* Read-only status register. */
            break;

        default:
            g_sb16.mixer[reg] = val;
            break;
    }
}

INTERNAL BYTE sb16_mixer_read(BYTE reg) {
    if (reg == SB16_MIX_IRQ_STATUS) {
        return (BYTE)(g_sb16.mixer[SB16_MIX_IRQ_STATUS] & 0x07u);
    }
    return g_sb16.mixer[reg];
}

/* ---- Exported API ---- */

WASM_EXPORT DWORD sb16_module_version(void) {
    return SB16_MODULE_VERSION;
}

WASM_EXPORT void sb16_init(WORD base_port) {
    sb16_zero_bytes((volatile BYTE *)&g_sb16, (DWORD)sizeof(g_sb16));
    g_sb16.base_port = (base_port != 0u) ? base_port : SB16_DEFAULT_BASE;
    sb16_mixer_reset_defaults();
    sb16_dsp_reset_state();
}

WASM_EXPORT void sb16_reset(void) {
    sb16_mixer_reset_defaults();
    sb16_dsp_reset_state();
    g_sb16.reset_line = 0u;
    g_sb16.reset_pending = 0u;
    g_sb16.test_reg = 0u;
    g_sb16.last_direct_dac = 0x80u;
    g_sb16.cmd_count = 0u;
    g_sb16.irq8_count = 0u;
    g_sb16.irq16_count = 0u;
    g_sb16.dma8_blocks_done = 0u;
    g_sb16.dma16_blocks_done = 0u;
}

WASM_EXPORT void sb16_port_write(WORD port, BYTE val) {
    DWORD off;
    if (port < g_sb16.base_port) {
        return;
    }
    off = (DWORD)(port - g_sb16.base_port);
    if (off > 0x0Fu) {
        return;
    }

    switch (off) {
        case SB16_PORT_MIXER_ADDR:
            g_sb16.mixer_index = val;
            break;

        case SB16_PORT_MIXER_DATA:
            sb16_mixer_write(g_sb16.mixer_index, val);
            break;

        case SB16_PORT_DSP_RESET:
            if (val & 0x01u) {
                g_sb16.reset_line = 1u;
                g_sb16.reset_pending = 1u;
                sb16_dsp_reset_state();
            } else {
                g_sb16.reset_line = 0u;
                if (g_sb16.reset_pending) {
                    g_sb16.reset_pending = 0u;
                    sb16_fifo_clear();
                    sb16_fifo_push(0xAAu);
                }
            }
            break;

        case SB16_PORT_DSP_WRITE:
            if (!g_sb16.cmd_active) {
                BYTE need = sb16_cmd_param_count(val);
                g_sb16.cmd_byte = val;
                g_sb16.cmd_param_len = 0u;
                g_sb16.cmd_param_need = need;
                if (need == 0u) {
                    sb16_exec_command(val, g_sb16.cmd_params);
                } else {
                    g_sb16.cmd_active = 1u;
                }
            } else {
                if (g_sb16.cmd_param_len < SB16_CMD_PARAM_MAX) {
                    g_sb16.cmd_params[g_sb16.cmd_param_len++] = val;
                }
                if (g_sb16.cmd_param_len >= g_sb16.cmd_param_need) {
                    BYTE cmd = g_sb16.cmd_byte;
                    g_sb16.cmd_active = 0u;
                    g_sb16.cmd_param_len = 0u;
                    g_sb16.cmd_param_need = 0u;
                    sb16_exec_command(cmd, g_sb16.cmd_params);
                }
            }
            break;

        default:
            break;
    }
}

WASM_EXPORT BYTE sb16_port_read(WORD port) {
    DWORD off;
    if (port < g_sb16.base_port) {
        return 0xFFu;
    }
    off = (DWORD)(port - g_sb16.base_port);
    if (off > 0x0Fu) {
        return 0xFFu;
    }

    switch (off) {
        case SB16_PORT_MIXER_ADDR:
            return g_sb16.mixer_index;

        case SB16_PORT_MIXER_DATA:
            return sb16_mixer_read(g_sb16.mixer_index);

        case SB16_PORT_DSP_READ:
            return sb16_fifo_pop();

        case SB16_PORT_DSP_WRITE:
            /* Bit 7 = 0 means DSP is ready to accept command/data. */
            return 0x7Fu;

        case SB16_PORT_DSP_READ_STATUS:
            /* Reading 0x22E acknowledges the 8-bit IRQ. */
            g_sb16.mixer[SB16_MIX_IRQ_STATUS] &= (BYTE)~SB16_IRQ_STAT_8BIT;
            return (g_sb16.read_count > 0u) ? 0xFFu : 0x7Fu;

        case SB16_PORT_DSP_IRQ16_ACK:
            /* Reading 0x22F acknowledges the 16-bit IRQ. */
            g_sb16.mixer[SB16_MIX_IRQ_STATUS] &= (BYTE)~SB16_IRQ_STAT_16BIT;
            return 0xFFu;

        default:
            return 0xFFu;
    }
}

/*
 * Advance active DMA / silence transfer counters by `units` samples.
 * Returns bitmask of newly raised IRQ status bits (bit 0 = 8-bit, bit 1 = 16-bit).
 */
WASM_EXPORT DWORD sb16_advance_dma(DWORD units) {
    DWORD raised = 0u;

    if (units == 0u) {
        return 0u;
    }

    if (g_sb16.silence_active) {
        if (units >= g_sb16.silence_remaining) {
            g_sb16.silence_active = 0u;
            g_sb16.silence_remaining = 0u;
            sb16_raise_irq8();
            raised |= SB16_IRQ_STAT_8BIT;
        } else {
            g_sb16.silence_remaining -= units;
        }
    }

    if (g_sb16.dma8_active && !g_sb16.dma8_paused) {
        DWORD rem = units;
        while (rem > 0u && g_sb16.dma8_active) {
            if (rem >= g_sb16.dma8_remaining) {
                rem -= g_sb16.dma8_remaining;
                g_sb16.dma8_blocks_done++;
                sb16_raise_irq8();
                raised |= SB16_IRQ_STAT_8BIT;
                if (g_sb16.dma8_auto_init && !g_sb16.dma8_auto_exit) {
                    g_sb16.dma8_remaining = g_sb16.dma8_block_len;
                } else {
                    g_sb16.dma8_active = 0u;
                    g_sb16.dma8_auto_init = 0u;
                    g_sb16.dma8_auto_exit = 0u;
                    g_sb16.dma8_remaining = 0u;
                }
            } else {
                g_sb16.dma8_remaining -= rem;
                rem = 0u;
            }
        }
    }

    if (g_sb16.dma16_active && !g_sb16.dma16_paused) {
        DWORD rem = units;
        while (rem > 0u && g_sb16.dma16_active) {
            if (rem >= g_sb16.dma16_remaining) {
                rem -= g_sb16.dma16_remaining;
                g_sb16.dma16_blocks_done++;
                sb16_raise_irq16();
                raised |= SB16_IRQ_STAT_16BIT;
                if (g_sb16.dma16_auto_init && !g_sb16.dma16_auto_exit) {
                    g_sb16.dma16_remaining = g_sb16.dma16_block_len;
                } else {
                    g_sb16.dma16_active = 0u;
                    g_sb16.dma16_auto_init = 0u;
                    g_sb16.dma16_auto_exit = 0u;
                    g_sb16.dma16_remaining = 0u;
                }
            } else {
                g_sb16.dma16_remaining -= rem;
                rem = 0u;
            }
        }
    }

    return raised;
}

/* ---- State query exports ---- */

WASM_EXPORT DWORD sb16_get_dsp_version(void) {
    return ((DWORD)SB16_DSP_VERSION_MAJOR << 8) | (DWORD)SB16_DSP_VERSION_MINOR;
}

WASM_EXPORT WORD sb16_get_base_port(void) {
    return g_sb16.base_port;
}

WASM_EXPORT DWORD sb16_get_speaker_on(void) {
    return (DWORD)g_sb16.speaker_on;
}

WASM_EXPORT DWORD sb16_get_time_constant(void) {
    return (DWORD)g_sb16.time_constant;
}

WASM_EXPORT DWORD sb16_get_output_rate_hz(void) {
    return g_sb16.output_rate_hz;
}

WASM_EXPORT DWORD sb16_get_input_rate_hz(void) {
    return g_sb16.input_rate_hz;
}

WASM_EXPORT DWORD sb16_get_dma_block_size(void) {
    return g_sb16.dma_block_size;
}

WASM_EXPORT DWORD sb16_get_irq_status(void) {
    return (DWORD)(g_sb16.mixer[SB16_MIX_IRQ_STATUS] & 0x07u);
}

WASM_EXPORT DWORD sb16_get_irq_number(void) {
    BYTE sel = g_sb16.mixer[SB16_MIX_IRQ_SELECT];
    if (sel & 0x08u) {
        return 10u;
    }
    if (sel & 0x04u) {
        return 7u;
    }
    if (sel & 0x02u) {
        return 5u;
    }
    if (sel & 0x01u) {
        return 9u;
    }
    return 0u;
}

WASM_EXPORT DWORD sb16_get_dma8_channel(void) {
    BYTE sel = g_sb16.mixer[SB16_MIX_DMA_SELECT];
    if (sel & 0x08u) {
        return 3u;
    }
    if (sel & 0x02u) {
        return 1u;
    }
    if (sel & 0x01u) {
        return 0u;
    }
    return 0xFFu;
}

WASM_EXPORT DWORD sb16_get_dma16_channel(void) {
    BYTE sel = g_sb16.mixer[SB16_MIX_DMA_SELECT];
    if (sel & 0x80u) {
        return 7u;
    }
    if (sel & 0x40u) {
        return 6u;
    }
    if (sel & 0x20u) {
        return 5u;
    }
    return 0xFFu;
}

WASM_EXPORT DWORD sb16_get_dma8_flags(void) {
    DWORD f = 0u;
    if (g_sb16.dma8_active)     { f |= SB16_FLAG_ACTIVE; }
    if (g_sb16.dma8_paused)     { f |= SB16_FLAG_PAUSED; }
    if (g_sb16.dma8_auto_init)  { f |= SB16_FLAG_AUTO_INIT; }
    if (g_sb16.dma8_stereo)     { f |= SB16_FLAG_STEREO; }
    if (g_sb16.dma8_signed)     { f |= SB16_FLAG_SIGNED; }
    if (g_sb16.dma8_record)     { f |= SB16_FLAG_RECORD; }
    if (g_sb16.speaker_on)      { f |= SB16_FLAG_SPEAKER_ON; }
    if (g_sb16.dma8_auto_exit)  { f |= SB16_FLAG_AUTO_EXIT; }
    if (g_sb16.dma8_fifo)       { f |= SB16_FLAG_FIFO; }
    if (g_sb16.dma8_high_speed) { f |= SB16_FLAG_HIGH_SPEED; }
    return f;
}

WASM_EXPORT DWORD sb16_get_dma16_flags(void) {
    DWORD f = SB16_FLAG_16BIT;
    if (g_sb16.dma16_active)    { f |= SB16_FLAG_ACTIVE; }
    if (g_sb16.dma16_paused)    { f |= SB16_FLAG_PAUSED; }
    if (g_sb16.dma16_auto_init) { f |= SB16_FLAG_AUTO_INIT; }
    if (g_sb16.dma16_stereo)    { f |= SB16_FLAG_STEREO; }
    if (g_sb16.dma16_signed)    { f |= SB16_FLAG_SIGNED; }
    if (g_sb16.dma16_record)    { f |= SB16_FLAG_RECORD; }
    if (g_sb16.speaker_on)      { f |= SB16_FLAG_SPEAKER_ON; }
    if (g_sb16.dma16_auto_exit) { f |= SB16_FLAG_AUTO_EXIT; }
    if (g_sb16.dma16_fifo)      { f |= SB16_FLAG_FIFO; }
    return f;
}

WASM_EXPORT DWORD sb16_get_dma8_remaining(void) {
    return g_sb16.dma8_remaining;
}

WASM_EXPORT DWORD sb16_get_dma16_remaining(void) {
    return g_sb16.dma16_remaining;
}

WASM_EXPORT DWORD sb16_get_dma8_blocks_done(void) {
    return g_sb16.dma8_blocks_done;
}

WASM_EXPORT DWORD sb16_get_dma16_blocks_done(void) {
    return g_sb16.dma16_blocks_done;
}

WASM_EXPORT DWORD sb16_get_cmd_count(void) {
    return g_sb16.cmd_count;
}

WASM_EXPORT DWORD sb16_get_irq8_count(void) {
    return g_sb16.irq8_count;
}

WASM_EXPORT DWORD sb16_get_irq16_count(void) {
    return g_sb16.irq16_count;
}

WASM_EXPORT DWORD sb16_get_mixer_reg(BYTE reg) {
    return (DWORD)sb16_mixer_read(reg);
}

WASM_EXPORT DWORD sb16_get_last_direct_dac(void) {
    return (DWORD)g_sb16.last_direct_dac;
}

WASM_EXPORT DWORD sb16_get_read_fifo_count(void) {
    return (DWORD)g_sb16.read_count;
}
