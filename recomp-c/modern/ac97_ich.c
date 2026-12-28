/*
 * Standalone freestanding wasm32 Intel ICH AC'97 (8086:2415) audio controller.
 *
 * Origins and specifications:
 *   - rust/crates/vibe-dev/src/ac97.rs (Intel ICH AC'97 PCI model targeting
 *     Windows XP/2000/98 inbox WDM driver ac97intc.sys / portcls.sys)
 *   - Intel 82801AA/AB/BA (ICH/ICH2) AC'97 Digital Controller Programmer's
 *     Reference Manual (PCI 8086:2415, BAR0 256B NAM, BAR1 64B NABM, INTA#)
 *   - AC'97 Component Specification Rev 2.2 (NAM mixer 0x00..0x7E, VRA)
 *   - SigmaTel STAC9708 codec vendor ID (0x8384 / 0x7608)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static state only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp or libm powf emitted (-fno-builtin + LUT).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int16_t  INT16;
typedef int32_t  INT32;

/* ---- Module & PCI constants ---- */

#define AC97_MODULE_VERSION      0x00010001u
#define AC97_PCI_VENDOR_ID       0x8086u
#define AC97_PCI_DEVICE_ID       0x2415u
#define AC97_PCI_CLASS_CODE      0x040100u
#define AC97_PCI_REVISION_ID     0x01u
#define AC97_PCI_SUBSYS_VENDOR   0x8086u
#define AC97_PCI_SUBSYS_ID       0x2415u
#define AC97_PCI_INT_PIN         1u

#define AC97_NAM_IO_SIZE         0x100u
#define AC97_NAM_REG_COUNT       (AC97_NAM_IO_SIZE / 2u)
#define AC97_NABM_IO_SIZE        0x40u

/* ---- NAM (BAR0) register offsets ---- */

#define NAM_RESET                0x00u
#define NAM_MASTER_VOL           0x02u
#define NAM_AUX_OUT_VOL          0x04u  /* Headphone / Aux Out */
#define NAM_MONO_VOL             0x06u
#define NAM_MASTER_TONE          0x08u
#define NAM_PC_BEEP_VOL          0x0Au
#define NAM_PHONE_VOL            0x0Cu
#define NAM_MIC_VOL              0x0Eu
#define NAM_LINE_IN_VOL          0x10u
#define NAM_CD_VOL               0x12u
#define NAM_VIDEO_VOL            0x14u
#define NAM_AUX_IN_VOL           0x16u
#define NAM_PCM_OUT_VOL          0x18u
#define NAM_RECORD_SELECT        0x1Au
#define NAM_RECORD_GAIN          0x1Cu
#define NAM_RECORD_GAIN_MIC      0x1Eu
#define NAM_GENERAL_PURPOSE      0x20u
#define NAM_3D_CONTROL           0x22u
#define NAM_POWERDOWN            0x26u
#define NAM_EXT_AUDIO_ID         0x28u
#define NAM_EXT_AUDIO_CTRL       0x2Au
#define NAM_FRONT_DAC_RATE       0x2Cu
#define NAM_SURROUND_DAC_RATE    0x2Eu
#define NAM_LFE_DAC_RATE         0x30u
#define NAM_ADC_RATE             0x32u
#define NAM_MIC_ADC_RATE         0x34u
#define NAM_VENDOR_ID1           0x7Cu
#define NAM_VENDOR_ID2           0x7Eu

#define NAM_POWERDOWN_READY      0x000Fu
#define NAM_EXT_AUDIO_VRA        0x0001u
#define AC97_DEFAULT_RATE        48000u
#define AC97_MIN_RATE            8000u
#define AC97_CODEC_VENDOR_ID1    0x8384u
#define AC97_CODEC_VENDOR_ID2    0x7608u  /* SigmaTel STAC9708 */

/* ---- NABM (BAR1) channel base offsets ---- */

#define NABM_PCM_IN_BASE         0x00u
#define NABM_PCM_OUT_BASE        0x10u
#define NABM_MIC_IN_BASE         0x20u

#define CH_PCM_IN                0u
#define CH_PCM_OUT               1u
#define CH_MIC_IN                2u
#define CH_COUNT                 3u

/* Per-channel register offsets relative to channel base */
#define CH_BDBAR                 0x00u
#define CH_CIV                   0x04u
#define CH_LVI                   0x05u
#define CH_SR                    0x06u
#define CH_PICB                  0x08u
#define CH_PIV                   0x0Au
#define CH_CR                    0x0Bu

/* NABM global registers */
#define NABM_GLOB_CNT            0x2Cu
#define NABM_GLOB_STA            0x30u
#define NABM_CAS                 0x34u

/* Channel Status Register (SR) bits */
#define SR_DCH                   (1u << 0)  /* DMA Controller Halted (RO) */
#define SR_CELV                  (1u << 1)  /* Current Equals Last Valid (RO) */
#define SR_LVBCI                 (1u << 2)  /* Last Valid Buffer Completion Int (W1C) */
#define SR_BCIS                  (1u << 3)  /* Buffer Completion Interrupt Status (W1C) */
#define SR_FIFOE                 (1u << 4)  /* FIFO Error Interrupt (W1C) */
#define SR_W1C_MASK              (SR_LVBCI | SR_BCIS | SR_FIFOE)

/* Channel Control Register (CR) bits */
#define CR_RPBM                  (1u << 0)  /* Run/Pause Bus Master */
#define CR_RR                    (1u << 1)  /* Reset Registers (self-clearing) */
#define CR_LVBIE                 (1u << 2)  /* Last Valid Buffer Int Enable */
#define CR_FEIE                  (1u << 3)  /* FIFO Error Int Enable */
#define CR_IOCE                  (1u << 4)  /* Interrupt On Completion Enable */
#define CR_RW_MASK               (CR_RPBM | CR_LVBIE | CR_FEIE | CR_IOCE)

/* Global Control (GLOB_CNT) bits */
#define GLOB_CNT_GIE             (1u << 0)
#define GLOB_CNT_COLD_RESET_N    (1u << 1)
#define GLOB_CNT_WARM_RESET      (1u << 2)
#define GLOB_CNT_SHUTDOWN        (1u << 3)

/* Global Status (GLOB_STA) bits */
#define GLOB_STA_PIINT           (1u << 5)
#define GLOB_STA_POINT           (1u << 6)
#define GLOB_STA_MCINT           (1u << 7)
#define GLOB_STA_PCR             (1u << 8)
#define GLOB_STA_W1C_MASK        ((1u << 0) | (1u << 1) | (1u << 10) | (1u << 11))

/* BDL (Buffer Descriptor List) constants */
#define BDL_ENTRIES              32u
#define BDL_ENTRY_BYTES          8u
#define BDL_IOC                  (1u << 15)
#define BDL_BUP                  (1u << 14)

/* Static scratch RAM window for standalone JS DMA testing */
#define AC97_DMA_RAM_SIZE        65536u
#define AC97_PCM_OUT_MAX_FRAMES  4096u

/* ---- Types ---- */

typedef struct {
    DWORD addr;
    WORD  samples;
    WORD  flags;
} Ac97BdlEntry;

typedef struct {
    DWORD        bdbar;
    BYTE         civ;
    BYTE         lvi;
    WORD         sr;
    WORD         picb;
    BYTE         piv;
    BYTE         cr;
    DWORD        cur_offset;
    Ac97BdlEntry cur_bdl;
    BYTE         cur_loaded;
    INT16        last_l;
    INT16        last_r;
} Ac97DmaChannel;

typedef struct {
    WORD           nam[AC97_NAM_REG_COUNT];
    Ac97DmaChannel channels[CH_COUNT];
    DWORD          glob_cnt;
    DWORD          glob_sta_latched;
    BYTE           cas;
    WORD           nam_base;
    WORD           nabm_base;
    DWORD          dma_frames_rendered;
    DWORD          dma_buffers_completed;
    DWORD          dma_ioc_count;
    DWORD          dma_lvb_count;
} Ac97State;

/* ---- Static storage (avoid 64 KiB wasm32 stack) ---- */

static Ac97State g_ac97;
static BYTE      g_dma_ram[AC97_DMA_RAM_SIZE];
static INT16     g_pcm_out[AC97_PCM_OUT_MAX_FRAMES * 2u];
static BYTE      g_bdl_scratch[BDL_ENTRY_BYTES];

/*
 * Exact Q15 attenuation LUT: round(32768 * 10^(-1.5 * step / 20))
 * for AC'97 1.5 dB/step volume registers (0..63 steps).
 */
static const WORD g_atten_q15[64] = {
    32768u, 27571u, 23198u, 19519u, 16423u, 13818u, 11627u,  9783u,
     8231u,  6925u,  5827u,  4903u,  4125u,  3471u,  2920u,  2457u,
     2068u,  1740u,  1464u,  1232u,  1036u,   872u,   734u,   617u,
      519u,   437u,   368u,   309u,   260u,   219u,   184u,   155u,
      130u,   110u,    92u,    78u,    65u,    55u,    46u,    39u,
       33u,    28u,    23u,    20u,    16u,    14u,    12u,    10u,
        8u,     7u,     6u,     5u,     4u,     3u,     3u,     2u,
        2u,     2u,     1u,     1u,     1u,     1u,     1u,     1u,
};

/* ---- Internal helpers (no libc builtins) ---- */

INTERNAL void zero_bytes(volatile BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void zero_words(volatile WORD *dst, DWORD count) {
    DWORD i;
    for (i = 0u; i < count; i++) {
        dst[i] = 0u;
    }
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return ((DWORD)p[0])
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)(((WORD)p[0]) | ((WORD)p[1] << 8));
}

INTERNAL INT16 read_i16_le(const BYTE *p) {
    return (INT16)read_le16(p);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL INT16 clamp_i16(INT32 v) {
    if (v > 32767) return (INT16)32767;
    if (v < -32768) return (INT16)-32768;
    return (INT16)v;
}

INTERNAL WORD nam_raw(WORD reg) {
    DWORD idx = (DWORD)((reg & 0xFEu) >> 1);
    if (idx < AC97_NAM_REG_COUNT) {
        return g_ac97.nam[idx];
    }
    return 0u;
}

INTERNAL void set_nam_raw(WORD reg, WORD val) {
    DWORD idx = (DWORD)((reg & 0xFEu) >> 1);
    if (idx < AC97_NAM_REG_COUNT) {
        g_ac97.nam[idx] = val;
    }
}

INTERNAL void ch_reset(Ac97DmaChannel *ch) {
    ch->bdbar = 0u;
    ch->civ = 0u;
    ch->lvi = 0u;
    ch->sr = (WORD)SR_DCH;
    ch->picb = 0u;
    ch->piv = 0u;
    ch->cr = 0u;
    ch->cur_offset = 0u;
    ch->cur_bdl.addr = 0u;
    ch->cur_bdl.samples = 0u;
    ch->cur_bdl.flags = 0u;
    ch->cur_loaded = 0u;
    ch->last_l = 0;
    ch->last_r = 0;
}

INTERNAL DWORD ch_running(const Ac97DmaChannel *ch) {
    return ((ch->cr & CR_RPBM) != 0u && (ch->sr & SR_DCH) == 0u) ? 1u : 0u;
}

INTERNAL DWORD ch_irq_pending(const Ac97DmaChannel *ch) {
    DWORD bcis  = ((ch->sr & SR_BCIS)  != 0u && (ch->cr & CR_IOCE)  != 0u) ? 1u : 0u;
    DWORD lvbci = ((ch->sr & SR_LVBCI) != 0u && (ch->cr & CR_LVBIE) != 0u) ? 1u : 0u;
    DWORD fifoe = ((ch->sr & SR_FIFOE) != 0u && (ch->cr & CR_FEIE)  != 0u) ? 1u : 0u;
    return (bcis | lvbci | fifoe);
}

INTERNAL BYTE ch_read8(const Ac97DmaChannel *ch, WORD reg) {
    switch (reg) {
        case 0x00u: return (BYTE)(ch->bdbar & 0xFFu);
        case 0x01u: return (BYTE)((ch->bdbar >> 8) & 0xFFu);
        case 0x02u: return (BYTE)((ch->bdbar >> 16) & 0xFFu);
        case 0x03u: return (BYTE)((ch->bdbar >> 24) & 0xFFu);
        case CH_CIV: return ch->civ;
        case CH_LVI: return ch->lvi;
        case 0x06u: return (BYTE)(ch->sr & 0xFFu);
        case 0x07u: return (BYTE)((ch->sr >> 8) & 0xFFu);
        case 0x08u: return (BYTE)(ch->picb & 0xFFu);
        case 0x09u: return (BYTE)((ch->picb >> 8) & 0xFFu);
        case CH_PIV: return ch->piv;
        case CH_CR:  return ch->cr;
        default:     return 0u;
    }
}

INTERNAL WORD ch_read16(const Ac97DmaChannel *ch, WORD reg) {
    WORD lo = (WORD)ch_read8(ch, reg);
    WORD hi = (WORD)ch_read8(ch, (WORD)(reg + 1u));
    return (WORD)(lo | (WORD)(hi << 8));
}

INTERNAL DWORD ch_read32(const Ac97DmaChannel *ch, WORD reg) {
    DWORD lo = (DWORD)ch_read16(ch, reg);
    DWORD hi = (DWORD)ch_read16(ch, (WORD)(reg + 2u));
    return lo | (hi << 16);
}

INTERNAL void ch_write8(Ac97DmaChannel *ch, WORD reg, BYTE val) {
    switch (reg) {
        case 0x00u:
        case 0x01u:
        case 0x02u:
        case 0x03u: {
            DWORD sh = (DWORD)(reg * 8u);
            DWORD mask = 0xFFu << sh;
            ch->bdbar = (ch->bdbar & ~mask) | ((DWORD)val << sh);
            /* ICH spec requires BDBAR to be 8-byte aligned. */
            ch->bdbar &= ~7u;
            break;
        }
        case CH_LVI:
            ch->lvi = (BYTE)(val & 0x1Fu);
            if (ch->lvi != ch->civ) {
                ch->sr = (WORD)(ch->sr & (WORD)(~SR_CELV));
            }
            break;
        case 0x06u:
            ch->sr = (WORD)(ch->sr & (WORD)(~((WORD)val & (WORD)SR_W1C_MASK)));
            break;
        case 0x07u:
            ch->sr = (WORD)(ch->sr & (WORD)(~(((WORD)val << 8) & (WORD)SR_W1C_MASK)));
            break;
        case CH_CR: {
            BYTE was_run;
            BYTE now_run;
            if ((val & CR_RR) != 0u) {
                ch_reset(ch);
                return;
            }
            was_run = (BYTE)((ch->cr & CR_RPBM) != 0u ? 1u : 0u);
            now_run = (BYTE)((val & CR_RPBM) != 0u ? 1u : 0u);
            ch->cr = (BYTE)(val & CR_RW_MASK);
            if (now_run && !was_run) {
                ch->sr = (WORD)(ch->sr & (WORD)(~SR_DCH));
                ch->piv = (BYTE)((ch->civ + 1u) & 0x1Fu);
            } else if (!now_run && was_run) {
                ch->sr = (WORD)(ch->sr | (WORD)SR_DCH);
            }
            break;
        }
        default:
            break;
    }
}

INTERNAL void ch_write16(Ac97DmaChannel *ch, WORD reg, WORD val) {
    ch_write8(ch, reg, (BYTE)(val & 0xFFu));
    ch_write8(ch, (WORD)(reg + 1u), (BYTE)((val >> 8) & 0xFFu));
}

INTERNAL void ch_write32(Ac97DmaChannel *ch, WORD reg, DWORD val) {
    ch_write16(ch, reg, (WORD)(val & 0xFFFFu));
    ch_write16(ch, (WORD)(reg + 2u), (WORD)((val >> 16) & 0xFFFFu));
}

INTERNAL DWORD read_bdl_entry(const BYTE *ram, DWORD ram_len, DWORD bdbar, BYTE index, Ac97BdlEntry *out) {
    DWORD off;
    DWORD idx_bytes = (DWORD)index * BDL_ENTRY_BYTES;
    if (bdbar > ram_len || idx_bytes > ram_len - bdbar) {
        return 0u;
    }
    off = bdbar + idx_bytes;
    if (BDL_ENTRY_BYTES > ram_len - off) {
        return 0u;
    }
    out->addr    = read_le32(ram + off);
    out->samples = read_le16(ram + off + 4u);
    out->flags   = read_le16(ram + off + 6u);
    return 1u;
}

INTERNAL void volume_gains_q15(WORD reg, BYTE mask, DWORD *out_l, DWORD *out_r) {
    BYTE left;
    BYTE right;
    if ((reg & 0x8000u) != 0u) {
        *out_l = 0u;
        *out_r = 0u;
        return;
    }
    right = (BYTE)((reg & 0xFFu) & mask);
    left  = (BYTE)(((reg >> 8) & 0xFFu) & mask);
    *out_l = (DWORD)g_atten_q15[left & 0x3Fu];
    *out_r = (DWORD)g_atten_q15[right & 0x3Fu];
}

INTERNAL void playback_gains_q15(DWORD *gain_l, DWORD *gain_r) {
    DWORD ml, mr, pl, pr;
    volume_gains_q15(nam_raw(NAM_MASTER_VOL), 0x3Fu, &ml, &mr);
    volume_gains_q15(nam_raw(NAM_PCM_OUT_VOL), 0x1Fu, &pl, &pr);
    *gain_l = (ml * pl + 16384u) >> 15;
    *gain_r = (mr * pr + 16384u) >> 15;
}

INTERNAL void complete_po_buffer_internal(Ac97DmaChannel *ch, const BYTE *ram, DWORD ram_len) {
    Ac97BdlEntry next;
    if ((ch->cur_bdl.flags & BDL_IOC) != 0u) {
        ch->sr = (WORD)(ch->sr | (WORD)SR_BCIS);
        g_ac97.dma_ioc_count++;
    }
    ch->cur_loaded = 0u;
    ch->cur_offset = 0u;
    g_ac97.dma_buffers_completed++;

    if (ch->civ == ch->lvi) {
        ch->sr = (WORD)(ch->sr | (WORD)(SR_LVBCI | SR_CELV | SR_DCH));
        ch->piv = (BYTE)((ch->civ + 1u) & 0x1Fu);
        g_ac97.dma_lvb_count++;
        return;
    }

    ch->civ = (BYTE)((ch->civ + 1u) & 0x1Fu);
    ch->piv = (BYTE)((ch->civ + 1u) & 0x1Fu);
    if (ram != 0 && read_bdl_entry(ram, ram_len, ch->bdbar, ch->civ, &next)) {
        ch->cur_bdl = next;
        ch->picb = next.samples;
        ch->cur_loaded = 1u;
    }
}

/* ---- Forward declarations for internal reuse ---- */

WASM_EXPORT void  ac97_reset_mixer(void);
WASM_EXPORT void  ac97_reset(void);
WASM_EXPORT WORD  ac97_nam_read16(DWORD offset);
WASM_EXPORT void  ac97_nam_write16(DWORD offset, WORD val);
WASM_EXPORT DWORD ac97_glob_sta(void);
WASM_EXPORT DWORD ac97_irq_pending(void);

INTERNAL void set_glob_cnt(DWORD val) {
    DWORD prev = g_ac97.glob_cnt;
    if ((val & GLOB_CNT_COLD_RESET_N) == 0u && (prev & GLOB_CNT_COLD_RESET_N) != 0u) {
        ac97_reset();
        return;
    }
    if ((val & GLOB_CNT_WARM_RESET) != 0u) {
        /* Warm reset wakes the codec without wiping mixer settings. */
        g_ac97.glob_sta_latched |= GLOB_STA_PCR;
        g_ac97.glob_cnt = (val & ~GLOB_CNT_WARM_RESET) | GLOB_CNT_COLD_RESET_N;
        return;
    }
    g_ac97.glob_cnt = val;
}

/* ---- Exported API: identity & lifecycle ---- */

WASM_EXPORT DWORD ac97_version(void) {
    return AC97_MODULE_VERSION;
}

WASM_EXPORT DWORD ac97_pci_vendor_id(void) {
    return AC97_PCI_VENDOR_ID;
}

WASM_EXPORT DWORD ac97_pci_device_id(void) {
    return AC97_PCI_DEVICE_ID;
}

WASM_EXPORT DWORD ac97_pci_class_code(void) {
    return AC97_PCI_CLASS_CODE;
}

WASM_EXPORT DWORD ac97_pci_revision_id(void) {
    return AC97_PCI_REVISION_ID;
}

WASM_EXPORT DWORD ac97_pci_int_pin(void) {
    return AC97_PCI_INT_PIN;
}

WASM_EXPORT DWORD ac97_nam_io_size(void) {
    return AC97_NAM_IO_SIZE;
}

WASM_EXPORT DWORD ac97_nabm_io_size(void) {
    return AC97_NABM_IO_SIZE;
}

WASM_EXPORT void ac97_reset_mixer(void) {
    zero_words(g_ac97.nam, AC97_NAM_REG_COUNT);
    set_nam_raw(NAM_MASTER_VOL,        0x8000u);
    set_nam_raw(NAM_AUX_OUT_VOL,       0x8000u);
    set_nam_raw(NAM_MONO_VOL,          0x8000u);
    set_nam_raw(NAM_MASTER_TONE,       0x0F0Fu);
    set_nam_raw(NAM_PC_BEEP_VOL,       0x0000u);
    set_nam_raw(NAM_PHONE_VOL,         0x8008u);
    set_nam_raw(NAM_MIC_VOL,           0x8008u);
    set_nam_raw(NAM_LINE_IN_VOL,       0x8808u);
    set_nam_raw(NAM_CD_VOL,            0x8808u);
    set_nam_raw(NAM_VIDEO_VOL,         0x8808u);
    set_nam_raw(NAM_AUX_IN_VOL,        0x8808u);
    set_nam_raw(NAM_PCM_OUT_VOL,       0x8808u);
    set_nam_raw(NAM_RECORD_SELECT,     0x0000u);
    set_nam_raw(NAM_RECORD_GAIN,       0x8000u);
    set_nam_raw(NAM_RECORD_GAIN_MIC,   0x8000u);
    set_nam_raw(NAM_GENERAL_PURPOSE,   0x0000u);
    set_nam_raw(NAM_3D_CONTROL,        0x0000u);
    set_nam_raw(NAM_POWERDOWN,         NAM_POWERDOWN_READY);
    set_nam_raw(NAM_EXT_AUDIO_ID,      NAM_EXT_AUDIO_VRA);
    set_nam_raw(NAM_EXT_AUDIO_CTRL,    0x0000u);
    set_nam_raw(NAM_FRONT_DAC_RATE,    AC97_DEFAULT_RATE);
    set_nam_raw(NAM_SURROUND_DAC_RATE, AC97_DEFAULT_RATE);
    set_nam_raw(NAM_LFE_DAC_RATE,      AC97_DEFAULT_RATE);
    set_nam_raw(NAM_ADC_RATE,          AC97_DEFAULT_RATE);
    set_nam_raw(NAM_MIC_ADC_RATE,      AC97_DEFAULT_RATE);
    set_nam_raw(NAM_VENDOR_ID1,        AC97_CODEC_VENDOR_ID1);
    set_nam_raw(NAM_VENDOR_ID2,        AC97_CODEC_VENDOR_ID2);
}

WASM_EXPORT void ac97_reset(void) {
    DWORD i;
    ac97_reset_mixer();
    for (i = 0u; i < CH_COUNT; i++) {
        ch_reset(&g_ac97.channels[i]);
    }
    g_ac97.glob_cnt = GLOB_CNT_COLD_RESET_N;
    g_ac97.glob_sta_latched = GLOB_STA_PCR;
    g_ac97.cas = 0u;
    g_ac97.nam_base = 0u;
    g_ac97.nabm_base = 0u;
    g_ac97.dma_frames_rendered = 0u;
    g_ac97.dma_buffers_completed = 0u;
    g_ac97.dma_ioc_count = 0u;
    g_ac97.dma_lvb_count = 0u;
}

WASM_EXPORT void ac97_init(void) {
    zero_bytes(g_dma_ram, AC97_DMA_RAM_SIZE);
    zero_bytes((volatile BYTE *)g_pcm_out, (DWORD)sizeof(g_pcm_out));
    zero_bytes(g_bdl_scratch, BDL_ENTRY_BYTES);
    ac97_reset();
}

/* ---- Exported API: NAM (BAR0) mixer accessors ---- */

WASM_EXPORT WORD ac97_nam_read16(DWORD offset) {
    WORD reg = (WORD)(offset & 0xFEu);
    switch (reg) {
        case NAM_POWERDOWN:
            return (WORD)((nam_raw(NAM_POWERDOWN) & (WORD)(~NAM_POWERDOWN_READY)) | (WORD)NAM_POWERDOWN_READY);
        case NAM_EXT_AUDIO_ID:
            return (WORD)NAM_EXT_AUDIO_VRA;
        case NAM_VENDOR_ID1:
            return (WORD)AC97_CODEC_VENDOR_ID1;
        case NAM_VENDOR_ID2:
            return (WORD)AC97_CODEC_VENDOR_ID2;
        default:
            return nam_raw(reg);
    }
}

WASM_EXPORT void ac97_nam_write16(DWORD offset, WORD val) {
    WORD reg = (WORD)(offset & 0xFEu);
    switch (reg) {
        case NAM_RESET:
            ac97_reset_mixer();
            break;
        case NAM_EXT_AUDIO_ID:
        case NAM_VENDOR_ID1:
        case NAM_VENDOR_ID2:
            /* Read-only codec identification registers. */
            break;
        case NAM_POWERDOWN:
            set_nam_raw(NAM_POWERDOWN, (WORD)((val & 0xFF00u) | NAM_POWERDOWN_READY));
            break;
        case NAM_EXT_AUDIO_CTRL: {
            WORD ctrl = (WORD)(val & NAM_EXT_AUDIO_VRA);
            set_nam_raw(NAM_EXT_AUDIO_CTRL, ctrl);
            if (ctrl == 0u) {
                set_nam_raw(NAM_FRONT_DAC_RATE,    AC97_DEFAULT_RATE);
                set_nam_raw(NAM_SURROUND_DAC_RATE, AC97_DEFAULT_RATE);
                set_nam_raw(NAM_LFE_DAC_RATE,      AC97_DEFAULT_RATE);
                set_nam_raw(NAM_ADC_RATE,          AC97_DEFAULT_RATE);
                set_nam_raw(NAM_MIC_ADC_RATE,      AC97_DEFAULT_RATE);
            }
            break;
        }
        case NAM_FRONT_DAC_RATE:
        case NAM_SURROUND_DAC_RATE:
        case NAM_LFE_DAC_RATE:
        case NAM_ADC_RATE:
        case NAM_MIC_ADC_RATE:
            if ((nam_raw(NAM_EXT_AUDIO_CTRL) & NAM_EXT_AUDIO_VRA) != 0u) {
                WORD rate = val;
                if (rate < AC97_MIN_RATE) rate = AC97_MIN_RATE;
                if (rate > AC97_DEFAULT_RATE) rate = AC97_DEFAULT_RATE;
                set_nam_raw(reg, rate);
            }
            break;
        case NAM_MASTER_VOL:
        case NAM_AUX_OUT_VOL:
        case NAM_MONO_VOL:
            set_nam_raw(reg, (WORD)(val & 0xBF3Fu));
            break;
        default:
            set_nam_raw(reg, val);
            break;
    }
}

WASM_EXPORT BYTE ac97_nam_read8(DWORD offset) {
    WORD w = ac97_nam_read16(offset & 0xFEu);
    return ((offset & 1u) == 0u) ? (BYTE)(w & 0xFFu) : (BYTE)((w >> 8) & 0xFFu);
}

WASM_EXPORT void ac97_nam_write8(DWORD offset, BYTE val) {
    DWORD reg = offset & 0xFEu;
    WORD cur = ac97_nam_read16(reg);
    WORD next = ((offset & 1u) == 0u)
        ? (WORD)((cur & 0xFF00u) | (WORD)val)
        : (WORD)((cur & 0x00FFu) | ((WORD)val << 8));
    ac97_nam_write16(reg, next);
}

WASM_EXPORT DWORD ac97_nam_read32(DWORD offset) {
    DWORD lo = (DWORD)ac97_nam_read16(offset);
    DWORD hi = (DWORD)ac97_nam_read16(offset + 2u);
    return lo | (hi << 16);
}

WASM_EXPORT void ac97_nam_write32(DWORD offset, DWORD val) {
    ac97_nam_write16(offset, (WORD)(val & 0xFFFFu));
    ac97_nam_write16(offset + 2u, (WORD)((val >> 16) & 0xFFFFu));
}

WASM_EXPORT DWORD ac97_front_dac_rate(void) {
    return (DWORD)nam_raw(NAM_FRONT_DAC_RATE);
}

WASM_EXPORT DWORD ac97_adc_rate(void) {
    return (DWORD)nam_raw(NAM_ADC_RATE);
}

WASM_EXPORT DWORD ac97_vra_enabled(void) {
    return ((nam_raw(NAM_EXT_AUDIO_CTRL) & NAM_EXT_AUDIO_VRA) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD ac97_playback_gain_left_q15(void) {
    DWORD gl, gr;
    playback_gains_q15(&gl, &gr);
    return gl;
}

WASM_EXPORT DWORD ac97_playback_gain_right_q15(void) {
    DWORD gl, gr;
    playback_gains_q15(&gl, &gr);
    return gr;
}

/* ---- Exported API: NABM (BAR1) bus-master accessors ---- */

WASM_EXPORT DWORD ac97_glob_sta(void) {
    DWORD sta = g_ac97.glob_sta_latched | GLOB_STA_PCR;
    if (ch_irq_pending(&g_ac97.channels[CH_PCM_IN]))  sta |= GLOB_STA_PIINT;
    if (ch_irq_pending(&g_ac97.channels[CH_PCM_OUT])) sta |= GLOB_STA_POINT;
    if (ch_irq_pending(&g_ac97.channels[CH_MIC_IN]))  sta |= GLOB_STA_MCINT;
    return sta;
}

WASM_EXPORT DWORD ac97_irq_pending(void) {
    return (ch_irq_pending(&g_ac97.channels[CH_PCM_IN])
          | ch_irq_pending(&g_ac97.channels[CH_PCM_OUT])
          | ch_irq_pending(&g_ac97.channels[CH_MIC_IN]));
}

WASM_EXPORT BYTE ac97_nabm_read8(DWORD offset) {
    WORD off = (WORD)(offset & 0x3Fu);
    if (off <= 0x0Fu) {
        return ch_read8(&g_ac97.channels[CH_PCM_IN], off);
    }
    if (off <= 0x1Fu) {
        return ch_read8(&g_ac97.channels[CH_PCM_OUT], (WORD)(off - NABM_PCM_OUT_BASE));
    }
    if (off <= 0x2Bu) {
        return ch_read8(&g_ac97.channels[CH_MIC_IN], (WORD)(off - NABM_MIC_IN_BASE));
    }
    if (off <= 0x2Fu) {
        return (BYTE)((g_ac97.glob_cnt >> ((off - NABM_GLOB_CNT) * 8u)) & 0xFFu);
    }
    if (off <= 0x33u) {
        return (BYTE)((ac97_glob_sta() >> ((off - NABM_GLOB_STA) * 8u)) & 0xFFu);
    }
    if (off == NABM_CAS) {
        BYTE prev = g_ac97.cas;
        g_ac97.cas = 1u;
        return prev;
    }
    return 0u;
}

WASM_EXPORT WORD ac97_nabm_read16(DWORD offset) {
    WORD off = (WORD)(offset & 0x3Fu);
    if (off <= 0x0Eu) {
        return ch_read16(&g_ac97.channels[CH_PCM_IN], off);
    }
    if (off >= 0x10u && off <= 0x1Eu) {
        return ch_read16(&g_ac97.channels[CH_PCM_OUT], (WORD)(off - NABM_PCM_OUT_BASE));
    }
    if (off >= 0x20u && off <= 0x2Au) {
        return ch_read16(&g_ac97.channels[CH_MIC_IN], (WORD)(off - NABM_MIC_IN_BASE));
    }
    if (off == 0x2Cu || off == 0x2Eu) {
        return (WORD)((g_ac97.glob_cnt >> ((off - NABM_GLOB_CNT) * 8u)) & 0xFFFFu);
    }
    if (off == 0x30u || off == 0x32u) {
        return (WORD)((ac97_glob_sta() >> ((off - NABM_GLOB_STA) * 8u)) & 0xFFFFu);
    }
    if (off == NABM_CAS) {
        return (WORD)ac97_nabm_read8(off);
    }
    {
        WORD lo = (WORD)ac97_nabm_read8(off);
        WORD hi = (WORD)ac97_nabm_read8((DWORD)((off + 1u) & 0x3Fu));
        return (WORD)(lo | (WORD)(hi << 8));
    }
}

WASM_EXPORT DWORD ac97_nabm_read32(DWORD offset) {
    WORD off = (WORD)(offset & 0x3Fu);
    if (off <= 0x0Cu) {
        return ch_read32(&g_ac97.channels[CH_PCM_IN], off);
    }
    if (off >= 0x10u && off <= 0x1Cu) {
        return ch_read32(&g_ac97.channels[CH_PCM_OUT], (WORD)(off - NABM_PCM_OUT_BASE));
    }
    if (off >= 0x20u && off <= 0x28u) {
        return ch_read32(&g_ac97.channels[CH_MIC_IN], (WORD)(off - NABM_MIC_IN_BASE));
    }
    if (off == NABM_GLOB_CNT) {
        return g_ac97.glob_cnt;
    }
    if (off == NABM_GLOB_STA) {
        return ac97_glob_sta();
    }
    if (off == NABM_CAS) {
        return (DWORD)ac97_nabm_read8(off);
    }
    {
        DWORD lo = (DWORD)ac97_nabm_read16(off);
        DWORD hi = (DWORD)ac97_nabm_read16((DWORD)((off + 2u) & 0x3Fu));
        return lo | (hi << 16);
    }
}

WASM_EXPORT void ac97_nabm_write8(DWORD offset, BYTE val) {
    WORD off = (WORD)(offset & 0x3Fu);
    if (off <= 0x0Fu) {
        ch_write8(&g_ac97.channels[CH_PCM_IN], off, val);
    } else if (off <= 0x1Fu) {
        ch_write8(&g_ac97.channels[CH_PCM_OUT], (WORD)(off - NABM_PCM_OUT_BASE), val);
    } else if (off <= 0x2Bu) {
        ch_write8(&g_ac97.channels[CH_MIC_IN], (WORD)(off - NABM_MIC_IN_BASE), val);
    } else if (off <= 0x2Fu) {
        DWORD sh = (DWORD)((off - NABM_GLOB_CNT) * 8u);
        DWORD next = (g_ac97.glob_cnt & ~(0xFFu << sh)) | ((DWORD)val << sh);
        set_glob_cnt(next);
    } else if (off <= 0x33u) {
        DWORD sh = (DWORD)((off - NABM_GLOB_STA) * 8u);
        g_ac97.glob_sta_latched &= ~(((DWORD)val << sh) & GLOB_STA_W1C_MASK);
    } else if (off == NABM_CAS) {
        g_ac97.cas = (BYTE)(val & 1u);
    }
}

WASM_EXPORT void ac97_nabm_write16(DWORD offset, WORD val) {
    WORD off = (WORD)(offset & 0x3Fu);
    if (off <= 0x0Eu) {
        ch_write16(&g_ac97.channels[CH_PCM_IN], off, val);
    } else if (off >= 0x10u && off <= 0x1Eu) {
        ch_write16(&g_ac97.channels[CH_PCM_OUT], (WORD)(off - NABM_PCM_OUT_BASE), val);
    } else if (off >= 0x20u && off <= 0x2Au) {
        ch_write16(&g_ac97.channels[CH_MIC_IN], (WORD)(off - NABM_MIC_IN_BASE), val);
    } else if (off == 0x2Cu || off == 0x2Eu) {
        DWORD sh = (DWORD)((off - NABM_GLOB_CNT) * 8u);
        DWORD next = (g_ac97.glob_cnt & ~(0xFFFFu << sh)) | ((DWORD)val << sh);
        set_glob_cnt(next);
    } else if (off == 0x30u || off == 0x32u) {
        DWORD sh = (DWORD)((off - NABM_GLOB_STA) * 8u);
        g_ac97.glob_sta_latched &= ~(((DWORD)val << sh) & GLOB_STA_W1C_MASK);
    } else if (off == NABM_CAS) {
        g_ac97.cas = (BYTE)(val & 1u);
    } else {
        ac97_nabm_write8(off, (BYTE)(val & 0xFFu));
        ac97_nabm_write8((DWORD)((off + 1u) & 0x3Fu), (BYTE)((val >> 8) & 0xFFu));
    }
}

WASM_EXPORT void ac97_nabm_write32(DWORD offset, DWORD val) {
    WORD off = (WORD)(offset & 0x3Fu);
    if (off <= 0x0Cu) {
        ch_write32(&g_ac97.channels[CH_PCM_IN], off, val);
    } else if (off >= 0x10u && off <= 0x1Cu) {
        ch_write32(&g_ac97.channels[CH_PCM_OUT], (WORD)(off - NABM_PCM_OUT_BASE), val);
    } else if (off >= 0x20u && off <= 0x28u) {
        ch_write32(&g_ac97.channels[CH_MIC_IN], (WORD)(off - NABM_MIC_IN_BASE), val);
    } else if (off == NABM_GLOB_CNT) {
        set_glob_cnt(val);
    } else if (off == NABM_GLOB_STA) {
        g_ac97.glob_sta_latched &= ~(val & GLOB_STA_W1C_MASK);
    } else if (off == NABM_CAS) {
        g_ac97.cas = (BYTE)(val & 1u);
    } else {
        ac97_nabm_write16(off, (WORD)(val & 0xFFFFu));
        ac97_nabm_write16((DWORD)((off + 2u) & 0x3Fu), (WORD)((val >> 16) & 0xFFFFu));
    }
}

/* ---- Exported API: 8-byte BDL entry encode/decode ---- */

WASM_EXPORT DWORD ac97_bdl_scratch_ptr(void) {
    return (DWORD)(uintptr_t)g_bdl_scratch;
}

WASM_EXPORT DWORD ac97_bdl_encode(BYTE *out8, DWORD addr, WORD samples, WORD flags) {
    if (out8 == 0) {
        return 0u;
    }
    write_le32(out8, addr);
    write_le16(out8 + 4u, samples);
    write_le16(out8 + 6u, flags);
    return BDL_ENTRY_BYTES;
}

WASM_EXPORT DWORD ac97_bdl_decode_addr(const BYTE *in8) {
    return (in8 == 0) ? 0u : read_le32(in8);
}

WASM_EXPORT DWORD ac97_bdl_decode_samples(const BYTE *in8) {
    return (in8 == 0) ? 0u : (DWORD)read_le16(in8 + 4u);
}

WASM_EXPORT DWORD ac97_bdl_decode_flags(const BYTE *in8) {
    return (in8 == 0) ? 0u : (DWORD)read_le16(in8 + 6u);
}

WASM_EXPORT DWORD ac97_bdl_is_ioc(WORD flags) {
    return ((flags & BDL_IOC) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD ac97_bdl_is_bup(WORD flags) {
    return ((flags & BDL_BUP) != 0u) ? 1u : 0u;
}

/* ---- Exported API: static DMA RAM & PCM output buffers ---- */

WASM_EXPORT DWORD ac97_ram_ptr(void) {
    return (DWORD)(uintptr_t)g_dma_ram;
}

WASM_EXPORT DWORD ac97_ram_size(void) {
    return AC97_DMA_RAM_SIZE;
}

WASM_EXPORT DWORD ac97_pcm_out_ptr(void) {
    return (DWORD)(uintptr_t)g_pcm_out;
}

WASM_EXPORT DWORD ac97_pcm_out_max_frames(void) {
    return AC97_PCM_OUT_MAX_FRAMES;
}

WASM_EXPORT DWORD ac97_ram_set_bdl(DWORD bdbar, BYTE index, DWORD addr, WORD samples, WORD flags) {
    DWORD idx = (DWORD)(index & 0x1Fu);
    DWORD off;
    if (bdbar > AC97_DMA_RAM_SIZE || (idx * BDL_ENTRY_BYTES) > AC97_DMA_RAM_SIZE - bdbar) {
        return 0u;
    }
    off = bdbar + idx * BDL_ENTRY_BYTES;
    if (BDL_ENTRY_BYTES > AC97_DMA_RAM_SIZE - off) {
        return 0u;
    }
    write_le32(g_dma_ram + off, addr);
    write_le16(g_dma_ram + off + 4u, samples);
    write_le16(g_dma_ram + off + 6u, flags);
    return 1u;
}

WASM_EXPORT DWORD ac97_ram_write_pcm_i16(DWORD addr, DWORD sample_index, INT32 sample) {
    DWORD byte_off = sample_index * 2u;
    if (addr > AC97_DMA_RAM_SIZE || byte_off > AC97_DMA_RAM_SIZE - addr) {
        return 0u;
    }
    byte_off = addr + byte_off;
    if (2u > AC97_DMA_RAM_SIZE - byte_off) {
        return 0u;
    }
    write_le16(g_dma_ram + byte_off, (WORD)clamp_i16(sample));
    return 1u;
}

/* ---- Exported API: PO DMA advance / IOC / LVB state machine ---- */

WASM_EXPORT DWORD ac97_po_step_frames(DWORD frames) {
    Ac97DmaChannel *ch = &g_ac97.channels[CH_PCM_OUT];
    DWORD gain_l, gain_r;
    DWORD frames_left;
    DWORD out_idx = 0u;

    if (frames > AC97_PCM_OUT_MAX_FRAMES) {
        frames = AC97_PCM_OUT_MAX_FRAMES;
    }

    playback_gains_q15(&gain_l, &gain_r);

    if (!ch_running(ch) || frames == 0u) {
        return ac97_irq_pending();
    }

    frames_left = frames;
    while (frames_left > 0u && ch_running(ch)) {
        if (!ch->cur_loaded) {
            Ac97BdlEntry entry;
            if (!read_bdl_entry(g_dma_ram, AC97_DMA_RAM_SIZE, ch->bdbar, ch->civ, &entry)) {
                ch->sr = (WORD)(ch->sr | (WORD)(SR_DCH | SR_FIFOE));
                break;
            }
            ch->cur_bdl = entry;
            ch->cur_offset = 0u;
            ch->picb = entry.samples;
            ch->piv = (BYTE)((ch->civ + 1u) & 0x1Fu);
            ch->cur_loaded = 1u;
        }

        if (ch->picb == 0u) {
            complete_po_buffer_internal(ch, g_dma_ram, AC97_DMA_RAM_SIZE);
            continue;
        }

        if (ch->picb >= 2u) {
            INT16 raw_l, raw_r, out_l, out_r;
            if (ch->cur_bdl.addr <= AC97_DMA_RAM_SIZE &&
                ch->cur_offset <= AC97_DMA_RAM_SIZE - ch->cur_bdl.addr &&
                4u <= AC97_DMA_RAM_SIZE - (ch->cur_bdl.addr + ch->cur_offset)) {
                DWORD byte_addr = ch->cur_bdl.addr + ch->cur_offset;
                raw_l = read_i16_le(g_dma_ram + byte_addr);
                raw_r = read_i16_le(g_dma_ram + byte_addr + 2u);
            } else {
                ch->sr = (WORD)(ch->sr | (WORD)SR_FIFOE);
                if ((ch->cur_bdl.flags & BDL_BUP) != 0u) {
                    raw_l = ch->last_l;
                    raw_r = ch->last_r;
                } else {
                    raw_l = 0;
                    raw_r = 0;
                }
            }

            out_l = clamp_i16(((INT32)raw_l * (INT32)gain_l) / 32768);
            out_r = clamp_i16(((INT32)raw_r * (INT32)gain_r) / 32768);
            ch->last_l = out_l;
            ch->last_r = out_r;

            g_pcm_out[out_idx++] = out_l;
            g_pcm_out[out_idx++] = out_r;

            ch->cur_offset += 4u;
            ch->picb = (WORD)(ch->picb - 2u);
            frames_left--;
            g_ac97.dma_frames_rendered++;

            if (ch->picb == 0u) {
                complete_po_buffer_internal(ch, g_dma_ram, AC97_DMA_RAM_SIZE);
            }
        } else {
            /* Odd trailing single sample in descriptor: complete cleanly. */
            ch->picb = 0u;
            complete_po_buffer_internal(ch, g_dma_ram, AC97_DMA_RAM_SIZE);
        }
    }

    if (frames_left > 0u) {
        INT16 fill_l = ((ch->cur_bdl.flags & BDL_BUP) != 0u) ? ch->last_l : 0;
        INT16 fill_r = ((ch->cur_bdl.flags & BDL_BUP) != 0u) ? ch->last_r : 0;
        while (frames_left > 0u) {
            g_pcm_out[out_idx++] = fill_l;
            g_pcm_out[out_idx++] = fill_r;
            frames_left--;
        }
    }

    return ac97_irq_pending();
}

WASM_EXPORT DWORD ac97_po_complete_buffer(WORD flags, WORD next_samples) {
    Ac97DmaChannel *ch = &g_ac97.channels[CH_PCM_OUT];
    ch->cur_bdl.flags = flags;
    ch->picb = 0u;
    complete_po_buffer_internal(ch, 0, 0u);
    if ((ch->sr & SR_DCH) == 0u) {
        ch->picb = next_samples;
        ch->cur_loaded = 1u;
    }
    return ac97_irq_pending();
}

WASM_EXPORT DWORD ac97_ch_running(BYTE ch_index) {
    if (ch_index >= CH_COUNT) return 0u;
    return ch_running(&g_ac97.channels[ch_index]);
}

WASM_EXPORT DWORD ac97_ch_irq_pending(BYTE ch_index) {
    if (ch_index >= CH_COUNT) return 0u;
    return ch_irq_pending(&g_ac97.channels[ch_index]);
}

WASM_EXPORT DWORD ac97_dma_frames_rendered(void) {
    return g_ac97.dma_frames_rendered;
}

WASM_EXPORT DWORD ac97_dma_buffers_completed(void) {
    return g_ac97.dma_buffers_completed;
}

WASM_EXPORT DWORD ac97_dma_ioc_count(void) {
    return g_ac97.dma_ioc_count;
}

WASM_EXPORT DWORD ac97_dma_lvb_count(void) {
    return g_ac97.dma_lvb_count;
}

WASM_EXPORT DWORD ac97_selftest(void) {
    DWORD fails = 0u;

    ac97_init();

    /* PCI constants */
    if (ac97_pci_vendor_id() != 0x8086u) fails++;
    if (ac97_pci_device_id() != 0x2415u) fails++;
    if (ac97_nam_read16(NAM_VENDOR_ID1) != 0x8384u) fails++;
    if (ac97_nam_read16(NAM_VENDOR_ID2) != 0x7608u) fails++;

    /* NAM reset & VRA */
    if ((ac97_nam_read16(NAM_POWERDOWN) & NAM_POWERDOWN_READY) != NAM_POWERDOWN_READY) fails++;
    if ((ac97_glob_sta() & GLOB_STA_PCR) == 0u) fails++;
    ac97_nam_write16(NAM_FRONT_DAC_RATE, 44100u);
    if (ac97_front_dac_rate() != 48000u) fails++;
    ac97_nam_write16(NAM_EXT_AUDIO_CTRL, NAM_EXT_AUDIO_VRA);
    ac97_nam_write16(NAM_FRONT_DAC_RATE, 44100u);
    if (ac97_front_dac_rate() != 44100u) fails++;
    ac97_nam_write16(NAM_EXT_AUDIO_CTRL, 0u);
    if (ac97_front_dac_rate() != 48000u) fails++;

    /* BDL encode/decode */
    ac97_bdl_encode(g_bdl_scratch, 0x00123450u, 1024u, (WORD)(BDL_IOC | BDL_BUP));
    if (ac97_bdl_decode_addr(g_bdl_scratch) != 0x00123450u) fails++;
    if (ac97_bdl_decode_samples(g_bdl_scratch) != 1024u) fails++;
    if (ac97_bdl_decode_flags(g_bdl_scratch) != (BDL_IOC | BDL_BUP)) fails++;

    /* PO DMA playback */
    ac97_nam_write16(NAM_MASTER_VOL, 0x0000u);
    ac97_nam_write16(NAM_PCM_OUT_VOL, 0x0000u);
    ac97_ram_write_pcm_i16(0x2000u, 0u, 1000);
    ac97_ram_write_pcm_i16(0x2000u, 1u, -1000);
    ac97_ram_write_pcm_i16(0x2000u, 2u, 2000);
    ac97_ram_write_pcm_i16(0x2000u, 3u, -2000);
    ac97_ram_write_pcm_i16(0x3000u, 0u, 3000);
    ac97_ram_write_pcm_i16(0x3000u, 1u, -3000);
    ac97_ram_write_pcm_i16(0x3000u, 2u, 4000);
    ac97_ram_write_pcm_i16(0x3000u, 3u, -4000);
    ac97_ram_set_bdl(0x1000u, 0u, 0x2000u, 4u, BDL_IOC);
    ac97_ram_set_bdl(0x1000u, 1u, 0x3000u, 4u, BDL_IOC);

    ac97_nabm_write32(NABM_PCM_OUT_BASE + CH_BDBAR, 0x1000u);
    ac97_nabm_write8(NABM_PCM_OUT_BASE + CH_LVI, 1u);
    ac97_nabm_write8(NABM_PCM_OUT_BASE + CH_CR, (BYTE)(CR_RPBM | CR_IOCE | CR_LVBIE));

    if (ac97_po_step_frames(1u) != 0u) fails++;
    if (ac97_nabm_read8(NABM_PCM_OUT_BASE + CH_CIV) != 0u) fails++;
    if (ac97_nabm_read16(NABM_PCM_OUT_BASE + CH_PICB) != 2u) fails++;
    if (g_pcm_out[0] != 1000 || g_pcm_out[1] != -1000) fails++;

    if (ac97_po_step_frames(1u) != 1u) fails++;
    if (ac97_nabm_read8(NABM_PCM_OUT_BASE + CH_CIV) != 1u) fails++;
    if ((ac97_nabm_read16(NABM_PCM_OUT_BASE + CH_SR) & SR_BCIS) == 0u) fails++;
    if ((ac97_glob_sta() & GLOB_STA_POINT) == 0u) fails++;

    ac97_nabm_write16(NABM_PCM_OUT_BASE + CH_SR, SR_BCIS);
    if (ac97_irq_pending() != 0u) fails++;

    if (ac97_po_step_frames(3u) != 1u) fails++;
    if ((ac97_nabm_read16(NABM_PCM_OUT_BASE + CH_SR) & (SR_LVBCI | SR_CELV | SR_DCH)) != (SR_LVBCI | SR_CELV | SR_DCH)) fails++;
    if (g_pcm_out[0] != 3000 || g_pcm_out[1] != -3000 || g_pcm_out[4] != 0) fails++;

    ac97_init();
    return fails;
}
