/*
 * Standalone freestanding wasm32 Intel 8272A / NEC uPD765 / 82077AA
 * Floppy Disk Controller (FDC, I/O ports 0x3F2..0x3F7).
 *
 * Implements the PC/AT floppy controller register interface and command
 * state machine:
 *   - 0x3F2 DOR (Digital Output Register): drive select, /RESET, DMA/IRQ
 *     enable gate, and motor enable bits 4..7.
 *   - 0x3F4 MSR (read): RQM (0x80), DIO (0x40), NDMA (0x20), CB (0x10),
 *     and drive seek-busy bits 0..3.
 *   - 0x3F4 DSR (write): software reset (bit 7), power down, data rate.
 *   - 0x3F5 FIFO data register (command, NDMA execution, result phases).
 *   - 0x3F7 DIR (read): disk-change flag (bit 7).
 *   - 0x3F7 CCR (write): data rate select bits 0..1.
 *
 * Commands implemented:
 *   - 0x03 SPECIFY (2 params, no result)
 *   - 0x04 SENSE DRIVE STATUS (1 param -> ST3)
 *   - 0x05 WRITE DATA (8 params -> 7-byte result; NDMA + DMA modes)
 *   - 0x06 READ DATA (8 params -> 7-byte result; NDMA + DMA modes)
 *   - 0x07 RECALIBRATE (1 param -> seek cyl 0, sense IRQ6)
 *   - 0x08 SENSE INTERRUPT STATUS (0 params -> ST0, PCN or 0x80)
 *   - 0x0A READ ID (1 param -> 7-byte result)
 *   - 0x0E DUMPREG (0 params -> 10-byte register dump)
 *   - 0x0F SEEK (2 params -> set cyl, sense IRQ6)
 *   - 0x10 VERSION (0 params -> 0x90)
 *   - 0x13 CONFIGURE (3 params, no result)
 *   - 0x14 / 0x94 UNLOCK / LOCK (0 params -> 0x00 / 0x10)
 *
 * Also exports ST0/ST1/ST2/ST3 status byte builders, standard floppy
 * geometry presets (360K, 720K, 1.2M, 1.44M, 2.88M), CHS <-> LBA helpers,
 * and binary state save/restore for deterministic snapshots.
 *
 * Repository origins:
 *   - src/dos/memory.ts (readFdcPort, writeFdcPort, writeFdcData,
 *     executeFdcCommand, fdcReset)
 *   - rust/crates/vibe-dev/src/memory.rs (fdc_read, fdc_write, fdc_data,
 *     fdc_exec, fdc_reset)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin).
 *   - All 8-bit parameters use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;

#define FDC_I8272_VERSION       0x00010000u
#define FDC_VERSION_BYTE        0x90u

/* I/O ports. */
#define FDC_PORT_SRA            0x3F0u
#define FDC_PORT_SRB            0x3F1u
#define FDC_PORT_DOR            0x3F2u
#define FDC_PORT_MSR            0x3F4u
#define FDC_PORT_DSR            0x3F4u
#define FDC_PORT_FIFO           0x3F5u
#define FDC_PORT_DIR            0x3F7u
#define FDC_PORT_CCR            0x3F7u

/* DOR bits. */
#define FDC_DOR_DRIVE_MASK      0x03u
#define FDC_DOR_RESET_N         0x04u /* 1 = active, 0 = held in reset */
#define FDC_DOR_DMA_EN          0x08u /* Enables IRQ6 and DMA requests */
#define FDC_DOR_MOTOR_SHIFT     4u

/* MSR bits. */
#define FDC_MSR_RQM             0x80u
#define FDC_MSR_DIO             0x40u
#define FDC_MSR_NDMA            0x20u
#define FDC_MSR_CB              0x10u

/* DSR bits. */
#define FDC_DSR_SW_RESET        0x80u
#define FDC_DSR_POWER_DOWN      0x40u
#define FDC_DSR_RATE_MASK       0x03u

/* DIR bits. */
#define FDC_DIR_DISK_CHANGE     0x80u

/* ST0 interrupt code (bits 7..6). */
#define FDC_ST0_IC_NORMAL       0x00u
#define FDC_ST0_IC_ABNORMAL     0x01u
#define FDC_ST0_IC_INVALID      0x02u
#define FDC_ST0_IC_POLL_CHANGE  0x03u

/* ST0 bit masks. */
#define FDC_ST0_SE              0x20u /* Seek End */
#define FDC_ST0_EC              0x10u /* Equipment Check */
#define FDC_ST0_NR              0x08u /* Not Ready */
#define FDC_ST0_HD              0x04u /* Head Address */

/* ST1 bit masks. */
#define FDC_ST1_EN              0x80u /* End of Cylinder */
#define FDC_ST1_DE              0x20u /* Data Error */
#define FDC_ST1_OR              0x10u /* Overrun / Underrun */
#define FDC_ST1_ND              0x04u /* No Data */
#define FDC_ST1_NW              0x02u /* Not Writable */
#define FDC_ST1_MA              0x01u /* Missing Address Mark */

/* ST2 bit masks. */
#define FDC_ST2_CM              0x40u /* Control Mark */
#define FDC_ST2_DD              0x20u /* Data Error in Data Field */
#define FDC_ST2_WC              0x10u /* Wrong Cylinder */
#define FDC_ST2_BC              0x02u /* Bad Cylinder */
#define FDC_ST2_MD              0x01u /* Missing Data Address Mark */

/* ST3 bit masks. */
#define FDC_ST3_WP              0x40u /* Write Protected */
#define FDC_ST3_RY              0x20u /* Ready */
#define FDC_ST3_T0              0x10u /* Track 0 */
#define FDC_ST3_TS              0x08u /* Two-Sided */
#define FDC_ST3_HD              0x04u /* Head Address */

/* Command opcodes (low 5 bits, after masking MT/MF/SK). */
#define FDC_CMD_SPECIFY         0x03u
#define FDC_CMD_SENSE_DRIVE     0x04u
#define FDC_CMD_WRITE_DATA      0x05u
#define FDC_CMD_READ_DATA       0x06u
#define FDC_CMD_RECALIBRATE     0x07u
#define FDC_CMD_SENSE_INT       0x08u
#define FDC_CMD_READ_ID         0x0Au
#define FDC_CMD_DUMPREG         0x0Eu
#define FDC_CMD_SEEK            0x0Fu
#define FDC_CMD_VERSION         0x10u
#define FDC_CMD_CONFIGURE       0x13u
#define FDC_CMD_LOCK            0x14u

/* Controller execution phases. */
#define FDC_PHASE_IDLE          0u
#define FDC_PHASE_PARAM         1u
#define FDC_PHASE_EXEC_READ     2u
#define FDC_PHASE_EXEC_WRITE    3u
#define FDC_PHASE_RESULT        4u

/* Queue and buffer capacities. */
#define FDC_MAX_DRIVES          4u
#define FDC_PARAM_CAP           16u
#define FDC_RESULT_CAP          16u
#define FDC_SENSE_CAP           8u
#define FDC_DATA_BUF_CAP        4096u
#define FDC_SCRATCH_CAP         256u

/* Snapshot wire format: 'F','D','C','1' + 68 bytes payload = 72 bytes. */
#define FDC_STATE_MAGIC0        0x46u /* 'F' */
#define FDC_STATE_MAGIC1        0x44u /* 'D' */
#define FDC_STATE_MAGIC2        0x43u /* 'C' */
#define FDC_STATE_MAGIC3        0x31u /* '1' */
#define FDC_STATE_SIZE          72u

#define FDC_INVALID_LBA         0xFFFFFFFFu

/* Geometry preset IDs. */
#define FDC_GEOM_360K           0u
#define FDC_GEOM_720K           1u
#define FDC_GEOM_1200K          2u
#define FDC_GEOM_1440K          3u
#define FDC_GEOM_2880K          4u
#define FDC_GEOM_PRESET_COUNT   5u

typedef struct {
    DWORD byte_size;
    WORD  cyls;
    BYTE  heads;
    BYTE  spt;
    WORD  bps;
    BYTE  data_rate; /* CCR code: 0=500K, 1=300K, 2=250K, 3=1M */
    BYTE  gap3;
} FdcGeomPreset;

typedef struct {
    BYTE cyl;
    BYTE head;
    BYTE sector;
    BYTE present;
    BYTE write_protect;
    BYTE disk_changed;
    BYTE seek_busy;
    WORD cyls;
    BYTE heads;
    BYTE spt;
    WORD bps;
} FdcDrive;

typedef struct {
    BYTE st0;
    BYTE pcn;
} FdcSenseEntry;

typedef struct {
    BYTE dor;
    BYTE dsr;
    BYTE ccr;
    BYTE srt_hut;
    BYTE hlt_nd;
    BYTE config_byte;
    BYTE pretrack;
    BYTE lock;
    BYTE perp_mode;
    BYTE gap_byte;
    BYTE eot;
    BYTE phase;
    BYTE cmd;
    BYTE param_expected;
    BYTE param_len;
    BYTE params[FDC_PARAM_CAP];
    BYTE result_pos;
    BYTE result_len;
    BYTE result[FDC_RESULT_CAP];
    BYTE sense_head;
    BYTE sense_len;
    FdcSenseEntry sense[FDC_SENSE_CAP];
    FdcDrive drives[FDC_MAX_DRIVES];
    BYTE irq_pending;
    DWORD irq_count;
    BYTE last_st0;
    BYTE last_st1;
    BYTE last_st2;
    BYTE last_cmd;
    DWORD last_lba;
    BYTE last_res_c;
    BYTE last_res_h;
    BYTE last_res_r;
    BYTE last_res_n;
    BYTE exec_mt;
    BYTE exec_drive;
    BYTE exec_c;
    BYTE exec_h;
    BYTE exec_r;
    BYTE exec_n;
    BYTE exec_eot;
    DWORD exec_pos;
    DWORD exec_len;
    BYTE exec_st0;
    BYTE exec_st1;
    BYTE exec_st2;
} FdcState;

/* Standard IBM PC floppy geometry presets. */
static const FdcGeomPreset g_geom_presets[FDC_GEOM_PRESET_COUNT] = {
    {  368640u, 40u, 2u,  9u, 512u, 2u, 0x2Au }, /* 360K  5.25" DD */
    {  737280u, 80u, 2u,  9u, 512u, 2u, 0x2Au }, /* 720K  3.5"  DD */
    { 1228800u, 80u, 2u, 15u, 512u, 0u, 0x1Bu }, /* 1.2M  5.25" HD */
    { 1474560u, 80u, 2u, 18u, 512u, 0u, 0x1Bu }, /* 1.44M 3.5"  HD */
    { 2949120u, 80u, 2u, 36u, 512u, 3u, 0x1Bu }, /* 2.88M 3.5"  ED */
};

static FdcState g_fdc;
static BYTE g_data_buf[FDC_DATA_BUF_CAP];
static BYTE g_scratch[FDC_SCRATCH_CAP];
static BYTE g_initialized;

INTERNAL void fdc_zero_bytes(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void fdc_raise_irq(void) {
    if ((g_fdc.dor & FDC_DOR_DMA_EN) != 0u) {
        g_fdc.irq_pending = 1u;
        g_fdc.irq_count++;
    }
}

INTERNAL void fdc_sense_clear(void) {
    g_fdc.sense_head = 0u;
    g_fdc.sense_len = 0u;
}

INTERNAL void fdc_sense_push(BYTE st0, BYTE pcn) {
    if (g_fdc.sense_len < FDC_SENSE_CAP) {
        BYTE idx = (BYTE)((g_fdc.sense_head + g_fdc.sense_len) % FDC_SENSE_CAP);
        g_fdc.sense[idx].st0 = st0;
        g_fdc.sense[idx].pcn = pcn;
        g_fdc.sense_len++;
    }
}

INTERNAL BYTE fdc_sense_pop(BYTE *out_st0, BYTE *out_pcn) {
    if (g_fdc.sense_len == 0u) {
        return 0u;
    }
    *out_st0 = g_fdc.sense[g_fdc.sense_head].st0;
    *out_pcn = g_fdc.sense[g_fdc.sense_head].pcn;
    g_fdc.sense_head = (BYTE)((g_fdc.sense_head + 1u) % FDC_SENSE_CAP);
    g_fdc.sense_len--;
    return 1u;
}

INTERNAL void fdc_result_clear(void) {
    g_fdc.result_pos = 0u;
    g_fdc.result_len = 0u;
}

INTERNAL void fdc_result_push(BYTE v) {
    if (g_fdc.result_len < FDC_RESULT_CAP) {
        g_fdc.result[g_fdc.result_len++] = v;
    }
}

INTERNAL void fdc_drive_apply_preset(BYTE drive, DWORD preset_id) {
    const FdcGeomPreset *g;
    FdcDrive *d;
    if (drive >= FDC_MAX_DRIVES || preset_id >= FDC_GEOM_PRESET_COUNT) {
        return;
    }
    g = &g_geom_presets[preset_id];
    d = &g_fdc.drives[drive];
    d->cyls = g->cyls;
    d->heads = g->heads;
    d->spt = g->spt;
    d->bps = g->bps;
}

INTERNAL void fdc_ensure_init(void) {
    BYTE i;
    if (g_initialized != 0u) {
        return;
    }
    fdc_zero_bytes((BYTE *)&g_fdc, (DWORD)sizeof(g_fdc));
    fdc_zero_bytes(g_data_buf, FDC_DATA_BUF_CAP);
    fdc_zero_bytes(g_scratch, FDC_SCRATCH_CAP);
    g_fdc.dor = FDC_DOR_RESET_N | FDC_DOR_DMA_EN;
    g_fdc.config_byte = 0x10u; /* FIFO disabled default until CONFIGURE */
    g_fdc.gap_byte = 0x1Bu;
    g_fdc.eot = 18u;
    for (i = 0u; i < FDC_MAX_DRIVES; i++) {
        fdc_drive_apply_preset(i, FDC_GEOM_1440K);
        g_fdc.drives[i].sector = 1u;
        g_fdc.drives[i].present = (BYTE)(i == 0u ? 1u : 0u);
    }
    g_initialized = 1u;
}

/* ---- Status byte builders ---- */

WASM_EXPORT BYTE fdc_build_st0(BYTE ic, BYTE se, BYTE ec, BYTE nr, BYTE hd, BYTE ds) {
    BYTE st0 = (BYTE)(((ic & 0x03u) << 6) | (ds & 0x03u));
    if (se != 0u) st0 |= FDC_ST0_SE;
    if (ec != 0u) st0 |= FDC_ST0_EC;
    if (nr != 0u) st0 |= FDC_ST0_NR;
    if (hd != 0u) st0 |= FDC_ST0_HD;
    return st0;
}

WASM_EXPORT BYTE fdc_build_st1(BYTE en, BYTE de, BYTE or_err, BYTE nd, BYTE nw, BYTE ma) {
    BYTE st1 = 0u;
    if (en != 0u)     st1 |= FDC_ST1_EN;
    if (de != 0u)     st1 |= FDC_ST1_DE;
    if (or_err != 0u) st1 |= FDC_ST1_OR;
    if (nd != 0u)     st1 |= FDC_ST1_ND;
    if (nw != 0u)     st1 |= FDC_ST1_NW;
    if (ma != 0u)     st1 |= FDC_ST1_MA;
    return st1;
}

WASM_EXPORT BYTE fdc_build_st2(BYTE cm, BYTE dd, BYTE wc, BYTE bc, BYTE md) {
    BYTE st2 = 0u;
    if (cm != 0u) st2 |= FDC_ST2_CM;
    if (dd != 0u) st2 |= FDC_ST2_DD;
    if (wc != 0u) st2 |= FDC_ST2_WC;
    if (bc != 0u) st2 |= FDC_ST2_BC;
    if (md != 0u) st2 |= FDC_ST2_MD;
    return st2;
}

WASM_EXPORT BYTE fdc_build_st3(BYTE wp, BYTE trk0, BYTE ts, BYTE hd, BYTE ds) {
    BYTE st3 = (BYTE)(FDC_ST3_RY | (ds & 0x03u));
    if (wp != 0u)   st3 |= FDC_ST3_WP;
    if (trk0 != 0u) st3 |= FDC_ST3_T0;
    if (ts != 0u)   st3 |= FDC_ST3_TS;
    if (hd != 0u)   st3 |= FDC_ST3_HD;
    return st3;
}

/* ---- Geometry helpers (360K / 720K / 1.2M / 1.44M / 2.88M) ---- */

WASM_EXPORT DWORD fdc_geom_preset_count(void) {
    return FDC_GEOM_PRESET_COUNT;
}

WASM_EXPORT DWORD fdc_geom_sector_size_code(BYTE n) {
    if (n > 6u) {
        return 0u;
    }
    return 128u << n;
}

WASM_EXPORT DWORD fdc_geom_by_id(
    DWORD preset_id,
    DWORD *out_bytes,
    DWORD *out_cyls,
    DWORD *out_heads,
    DWORD *out_spt,
    DWORD *out_bps
) {
    const FdcGeomPreset *g;
    if (preset_id >= FDC_GEOM_PRESET_COUNT) {
        return 0u;
    }
    g = &g_geom_presets[preset_id];
    if (out_bytes != NULL) *out_bytes = g->byte_size;
    if (out_cyls  != NULL) *out_cyls  = g->cyls;
    if (out_heads != NULL) *out_heads = g->heads;
    if (out_spt   != NULL) *out_spt   = g->spt;
    if (out_bps   != NULL) *out_bps   = g->bps;
    return 1u;
}

WASM_EXPORT DWORD fdc_geom_from_size(
    DWORD byte_size,
    DWORD *out_cyls,
    DWORD *out_heads,
    DWORD *out_spt,
    DWORD *out_bps
) {
    DWORD i;
    for (i = 0u; i < FDC_GEOM_PRESET_COUNT; i++) {
        if (g_geom_presets[i].byte_size == byte_size) {
            if (out_cyls  != NULL) *out_cyls  = g_geom_presets[i].cyls;
            if (out_heads != NULL) *out_heads = g_geom_presets[i].heads;
            if (out_spt   != NULL) *out_spt   = g_geom_presets[i].spt;
            if (out_bps   != NULL) *out_bps   = g_geom_presets[i].bps;
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT DWORD fdc_chs_to_lba(DWORD c, DWORD h, DWORD s, DWORD heads, DWORD spt) {
    if (heads == 0u || spt == 0u || h >= heads || s == 0u || s > spt) {
        return FDC_INVALID_LBA;
    }
    return ((c * heads) + h) * spt + (s - 1u);
}

WASM_EXPORT DWORD fdc_lba_to_chs(
    DWORD lba,
    DWORD heads,
    DWORD spt,
    DWORD *out_c,
    DWORD *out_h,
    DWORD *out_s
) {
    DWORD track_sectors;
    DWORD c;
    DWORD rem;
    DWORD h;
    DWORD s;
    if (heads == 0u || spt == 0u) {
        return 0u;
    }
    track_sectors = heads * spt;
    c = lba / track_sectors;
    rem = lba % track_sectors;
    h = rem / spt;
    s = (rem % spt) + 1u;
    if (out_c != NULL) *out_c = c;
    if (out_h != NULL) *out_h = h;
    if (out_s != NULL) *out_s = s;
    return 1u;
}

/* ---- Result and execution helpers ---- */

INTERNAL void fdc_push_rw_result(BYTE st0, BYTE st1, BYTE st2, BYTE c, BYTE h, BYTE r, BYTE n) {
    fdc_result_clear();
    fdc_result_push(st0);
    fdc_result_push(st1);
    fdc_result_push(st2);
    fdc_result_push(c);
    fdc_result_push(h);
    fdc_result_push(r);
    fdc_result_push(n);
    g_fdc.last_st0 = st0;
    g_fdc.last_st1 = st1;
    g_fdc.last_st2 = st2;
    g_fdc.last_res_c = c;
    g_fdc.last_res_h = h;
    g_fdc.last_res_r = r;
    g_fdc.last_res_n = n;
    g_fdc.phase = FDC_PHASE_RESULT;
}

INTERNAL void fdc_finish_exec(void) {
    BYTE drive = g_fdc.exec_drive;
    BYTE c = g_fdc.exec_c;
    BYTE h = g_fdc.exec_h;
    BYTE r = g_fdc.exec_r;
    BYTE n = g_fdc.exec_n;
    BYTE eot = g_fdc.exec_eot;
    BYTE mt = g_fdc.exec_mt;
    FdcDrive *d = &g_fdc.drives[drive];

    if (r < eot && r < d->spt) {
        r++;
    } else if (mt != 0u && h == 0u && d->heads > 1u) {
        h = 1u;
        r = 1u;
    } else {
        c = (BYTE)(c + 1u);
        if (mt != 0u) {
            h = 0u;
        }
        r = 1u;
    }
    d->cyl = (BYTE)(c < d->cyls ? c : (BYTE)(d->cyls > 0u ? d->cyls - 1u : 0u));
    d->head = h;
    d->sector = r;

    fdc_push_rw_result(g_fdc.exec_st0, g_fdc.exec_st1, g_fdc.exec_st2, c, h, r, n);
    fdc_raise_irq();
}

INTERNAL void fdc_start_rw(BYTE is_write, BYTE full_cmd, const BYTE *p) {
    BYTE drive = (BYTE)(p[0] & 0x03u);
    BYTE hds = (BYTE)((p[0] >> 2) & 0x01u);
    BYTE mt = (BYTE)((full_cmd >> 7) & 0x01u);
    BYTE c = p[1];
    BYTE h = p[2];
    BYTE r = p[3];
    BYTE n = p[4];
    BYTE eot = p[5];
    BYTE dtl = p[7];
    FdcDrive *d = &g_fdc.drives[drive];
    DWORD sector_bytes;
    DWORD lba;
    BYTE st0;
    BYTE st1;
    BYTE st2;

    g_fdc.gap_byte = p[6];
    g_fdc.eot = eot;

    if (d->present == 0u) {
        st0 = fdc_build_st0(FDC_ST0_IC_ABNORMAL, 0u, 0u, 1u, hds, drive);
        st1 = fdc_build_st1(0u, 0u, 0u, 1u, 0u, 1u);
        st2 = 0u;
        g_fdc.last_lba = FDC_INVALID_LBA;
        fdc_push_rw_result(st0, st1, st2, c, h, r, n);
        fdc_raise_irq();
        return;
    }

    if (is_write != 0u && d->write_protect != 0u) {
        st0 = fdc_build_st0(FDC_ST0_IC_ABNORMAL, 0u, 0u, 0u, hds, drive);
        st1 = fdc_build_st1(0u, 0u, 0u, 0u, 1u, 0u);
        st2 = 0u;
        g_fdc.last_lba = FDC_INVALID_LBA;
        fdc_push_rw_result(st0, st1, st2, c, h, r, n);
        fdc_raise_irq();
        return;
    }

    if (c >= d->cyls) {
        st0 = fdc_build_st0(FDC_ST0_IC_ABNORMAL, 0u, 0u, 0u, hds, drive);
        st1 = fdc_build_st1(0u, 0u, 0u, 1u, 0u, 0u);
        st2 = fdc_build_st2(0u, 0u, 1u, 0u, 0u);
        g_fdc.last_lba = FDC_INVALID_LBA;
        fdc_push_rw_result(st0, st1, st2, c, h, r, n);
        fdc_raise_irq();
        return;
    }

    lba = fdc_chs_to_lba(c, h, r, d->heads, d->spt);
    if (lba == FDC_INVALID_LBA) {
        st0 = fdc_build_st0(FDC_ST0_IC_ABNORMAL, 0u, 0u, 0u, hds, drive);
        st1 = fdc_build_st1(0u, 0u, 0u, 1u, 0u, 0u);
        st2 = 0u;
        g_fdc.last_lba = FDC_INVALID_LBA;
        fdc_push_rw_result(st0, st1, st2, c, h, r, n);
        fdc_raise_irq();
        return;
    }

    sector_bytes = (n == 0u && dtl > 0u) ? (DWORD)dtl : fdc_geom_sector_size_code(n);
    if (sector_bytes == 0u || sector_bytes > FDC_DATA_BUF_CAP) {
        sector_bytes = (d->bps <= FDC_DATA_BUF_CAP) ? (DWORD)d->bps : FDC_DATA_BUF_CAP;
    }

    d->cyl = c;
    d->head = h;
    d->sector = r;
    g_fdc.last_lba = lba;

    g_fdc.exec_mt = mt;
    g_fdc.exec_drive = drive;
    g_fdc.exec_c = c;
    g_fdc.exec_h = h;
    g_fdc.exec_r = r;
    g_fdc.exec_n = n;
    g_fdc.exec_eot = eot;
    g_fdc.exec_pos = 0u;
    g_fdc.exec_len = sector_bytes;
    g_fdc.exec_st0 = fdc_build_st0(FDC_ST0_IC_NORMAL, 0u, 0u, 0u, hds, drive);
    g_fdc.exec_st1 = 0u;
    g_fdc.exec_st2 = 0u;

    /* Non-DMA mode (SPECIFY byte 1 bit 0): CPU transfers via port 0x3F5. */
    if ((g_fdc.hlt_nd & 0x01u) != 0u) {
        g_fdc.phase = (BYTE)(is_write != 0u ? FDC_PHASE_EXEC_WRITE : FDC_PHASE_EXEC_READ);
    } else {
        /* DMA mode: transfer completes against g_data_buf and enters result phase. */
        fdc_finish_exec();
    }
}

INTERNAL void fdc_exec_command(BYTE full_cmd, const BYTE *p) {
    BYTE op = (BYTE)(full_cmd & 0x1Fu);
    g_fdc.last_cmd = full_cmd;

    switch (op) {
        case FDC_CMD_SPECIFY:
            g_fdc.srt_hut = p[0];
            g_fdc.hlt_nd = p[1];
            g_fdc.phase = FDC_PHASE_IDLE;
            break;

        case FDC_CMD_CONFIGURE:
            g_fdc.config_byte = p[1];
            g_fdc.pretrack = p[2];
            g_fdc.phase = FDC_PHASE_IDLE;
            break;

        case FDC_CMD_SENSE_DRIVE: {
            BYTE drive = (BYTE)(p[0] & 0x03u);
            BYTE hd = (BYTE)((p[0] >> 2) & 0x01u);
            FdcDrive *d = &g_fdc.drives[drive];
            BYTE trk0 = (BYTE)((d->present != 0u && d->cyl == 0u) ? 1u : 0u);
            BYTE ts = (BYTE)(d->heads > 1u ? 1u : 0u);
            BYTE st3 = fdc_build_st3(d->write_protect, trk0, ts, hd, drive);
            fdc_result_clear();
            fdc_result_push(st3);
            g_fdc.phase = FDC_PHASE_RESULT;
            break;
        }

        case FDC_CMD_RECALIBRATE: {
            BYTE drive = (BYTE)(p[0] & 0x03u);
            FdcDrive *d = &g_fdc.drives[drive];
            BYTE st0;
            d->cyl = 0u;
            d->seek_busy = 0u;
            d->disk_changed = 0u;
            st0 = fdc_build_st0(FDC_ST0_IC_NORMAL, 1u, 0u, 0u, 0u, drive);
            fdc_sense_push(st0, 0u);
            g_fdc.last_st0 = st0;
            g_fdc.phase = FDC_PHASE_IDLE;
            fdc_raise_irq();
            break;
        }

        case FDC_CMD_SEEK: {
            BYTE drive = (BYTE)(p[0] & 0x03u);
            BYTE hds = (BYTE)((p[0] >> 2) & 0x01u);
            BYTE ncn = p[1];
            FdcDrive *d = &g_fdc.drives[drive];
            BYTE st0;
            d->cyl = ncn;
            d->head = hds;
            d->seek_busy = 0u;
            d->disk_changed = 0u;
            st0 = fdc_build_st0(FDC_ST0_IC_NORMAL, 1u, 0u, 0u, hds, drive);
            fdc_sense_push(st0, ncn);
            g_fdc.last_st0 = st0;
            g_fdc.phase = FDC_PHASE_IDLE;
            fdc_raise_irq();
            break;
        }

        case FDC_CMD_SENSE_INT: {
            BYTE st0 = 0u;
            BYTE pcn = 0u;
            fdc_result_clear();
            if (fdc_sense_pop(&st0, &pcn) != 0u) {
                fdc_result_push(st0);
                fdc_result_push(pcn);
                g_fdc.last_st0 = st0;
            } else {
                fdc_result_push(0x80u); /* Invalid command: no interrupt pending */
                g_fdc.last_st0 = 0x80u;
            }
            g_fdc.irq_pending = 0u;
            g_fdc.phase = FDC_PHASE_RESULT;
            break;
        }

        case FDC_CMD_READ_ID: {
            BYTE drive = (BYTE)(p[0] & 0x03u);
            BYTE hds = (BYTE)((p[0] >> 2) & 0x01u);
            FdcDrive *d = &g_fdc.drives[drive];
            BYTE st0;
            BYTE st1;
            BYTE st2 = 0u;
            BYTE n = 2u; /* 512 bytes/sector */
            if (d->bps == 128u) n = 0u;
            else if (d->bps == 256u) n = 1u;
            else if (d->bps == 1024u) n = 3u;
            if (d->present == 0u) {
                st0 = fdc_build_st0(FDC_ST0_IC_ABNORMAL, 0u, 0u, 1u, hds, drive);
                st1 = fdc_build_st1(0u, 0u, 0u, 0u, 0u, 1u);
            } else {
                d->head = hds;
                st0 = fdc_build_st0(FDC_ST0_IC_NORMAL, 0u, 0u, 0u, hds, drive);
                st1 = 0u;
            }
            fdc_push_rw_result(st0, st1, st2, d->cyl, d->head, d->sector, n);
            fdc_raise_irq();
            break;
        }

        case FDC_CMD_READ_DATA:
            fdc_start_rw(0u, full_cmd, p);
            break;

        case FDC_CMD_WRITE_DATA:
            fdc_start_rw(1u, full_cmd, p);
            break;

        case FDC_CMD_VERSION:
            fdc_result_clear();
            fdc_result_push(FDC_VERSION_BYTE);
            g_fdc.phase = FDC_PHASE_RESULT;
            break;

        case FDC_CMD_DUMPREG:
            fdc_result_clear();
            fdc_result_push(g_fdc.drives[0].cyl);
            fdc_result_push(g_fdc.drives[1].cyl);
            fdc_result_push(g_fdc.drives[2].cyl);
            fdc_result_push(g_fdc.drives[3].cyl);
            fdc_result_push(g_fdc.srt_hut);
            fdc_result_push(g_fdc.hlt_nd);
            fdc_result_push(g_fdc.eot);
            fdc_result_push((BYTE)(((g_fdc.lock & 0x01u) << 7) | (g_fdc.perp_mode & 0x7Fu)));
            fdc_result_push(g_fdc.config_byte);
            fdc_result_push(g_fdc.pretrack);
            g_fdc.phase = FDC_PHASE_RESULT;
            break;

        case FDC_CMD_LOCK:
            g_fdc.lock = (BYTE)((full_cmd & 0x80u) != 0u ? 1u : 0u);
            fdc_result_clear();
            fdc_result_push((BYTE)(g_fdc.lock != 0u ? 0x10u : 0x00u));
            g_fdc.phase = FDC_PHASE_RESULT;
            break;

        default:
            fdc_result_clear();
            fdc_result_push(0x80u);
            g_fdc.last_st0 = 0x80u;
            g_fdc.phase = FDC_PHASE_RESULT;
            break;
    }
}

INTERNAL void fdc_write_fifo(BYTE v) {
    BYTE op;
    if (g_fdc.phase == FDC_PHASE_EXEC_WRITE) {
        if (g_fdc.exec_pos < g_fdc.exec_len && g_fdc.exec_pos < FDC_DATA_BUF_CAP) {
            g_data_buf[g_fdc.exec_pos++] = v;
        }
        if (g_fdc.exec_pos >= g_fdc.exec_len) {
            fdc_finish_exec();
        }
        return;
    }

    if (g_fdc.phase == FDC_PHASE_PARAM) {
        if (g_fdc.param_len < FDC_PARAM_CAP) {
            g_fdc.params[g_fdc.param_len++] = v;
        }
        if (g_fdc.param_len >= g_fdc.param_expected) {
            BYTE cmd = g_fdc.cmd;
            BYTE local_params[FDC_PARAM_CAP];
            BYTE i;
            for (i = 0u; i < g_fdc.param_len; i++) {
                local_params[i] = g_fdc.params[i];
            }
            g_fdc.param_expected = 0u;
            g_fdc.param_len = 0u;
            fdc_exec_command(cmd, local_params);
        }
        return;
    }

    /* New command byte. */
    fdc_result_clear();
    g_fdc.param_len = 0u;
    g_fdc.cmd = v;
    op = (BYTE)(v & 0x1Fu);

    switch (op) {
        case FDC_CMD_SPECIFY:
        case FDC_CMD_SEEK:
            g_fdc.param_expected = 2u;
            g_fdc.phase = FDC_PHASE_PARAM;
            break;
        case FDC_CMD_SENSE_DRIVE:
        case FDC_CMD_RECALIBRATE:
        case FDC_CMD_READ_ID:
            g_fdc.param_expected = 1u;
            g_fdc.phase = FDC_PHASE_PARAM;
            break;
        case FDC_CMD_CONFIGURE:
            g_fdc.param_expected = 3u;
            g_fdc.phase = FDC_PHASE_PARAM;
            break;
        case FDC_CMD_READ_DATA:
        case FDC_CMD_WRITE_DATA:
            g_fdc.param_expected = 8u;
            g_fdc.phase = FDC_PHASE_PARAM;
            break;
        default:
            g_fdc.param_expected = 0u;
            fdc_exec_command(v, g_fdc.params);
            break;
    }
}

INTERNAL BYTE fdc_read_fifo(void) {
    if (g_fdc.phase == FDC_PHASE_EXEC_READ) {
        BYTE v = 0u;
        if (g_fdc.exec_pos < g_fdc.exec_len && g_fdc.exec_pos < FDC_DATA_BUF_CAP) {
            v = g_data_buf[g_fdc.exec_pos++];
        }
        if (g_fdc.exec_pos >= g_fdc.exec_len) {
            fdc_finish_exec();
        }
        return v;
    }

    if (g_fdc.phase == FDC_PHASE_RESULT && g_fdc.result_pos < g_fdc.result_len) {
        BYTE v = g_fdc.result[g_fdc.result_pos++];
        if (g_fdc.result_pos >= g_fdc.result_len) {
            fdc_result_clear();
            g_fdc.phase = FDC_PHASE_IDLE;
        }
        return v;
    }

    return 0x00u;
}

INTERNAL BYTE fdc_compute_msr(void) {
    BYTE msr = 0u;
    BYTE d;
    if ((g_fdc.dor & FDC_DOR_RESET_N) == 0u) {
        return 0x00u;
    }
    switch (g_fdc.phase) {
        case FDC_PHASE_RESULT:
            msr = FDC_MSR_RQM | FDC_MSR_DIO | FDC_MSR_CB;
            break;
        case FDC_PHASE_PARAM:
            msr = FDC_MSR_RQM | FDC_MSR_CB;
            break;
        case FDC_PHASE_EXEC_READ:
            msr = FDC_MSR_RQM | FDC_MSR_DIO | FDC_MSR_NDMA | FDC_MSR_CB;
            break;
        case FDC_PHASE_EXEC_WRITE:
            msr = FDC_MSR_RQM | FDC_MSR_NDMA | FDC_MSR_CB;
            break;
        default:
            msr = FDC_MSR_RQM;
            break;
    }
    for (d = 0u; d < FDC_MAX_DRIVES; d++) {
        if (g_fdc.drives[d].seek_busy != 0u) {
            msr |= (BYTE)(1u << d);
        }
    }
    return msr;
}

/* ---- Exported lifecycle and port I/O ---- */

WASM_EXPORT DWORD fdc_version(void) {
    return FDC_I8272_VERSION;
}

WASM_EXPORT void fdc_reset(void) {
    BYTE d;
    fdc_ensure_init();
    g_fdc.phase = FDC_PHASE_IDLE;
    g_fdc.cmd = 0u;
    g_fdc.param_expected = 0u;
    g_fdc.param_len = 0u;
    fdc_result_clear();
    fdc_sense_clear();
    g_fdc.exec_pos = 0u;
    g_fdc.exec_len = 0u;
    for (d = 0u; d < FDC_MAX_DRIVES; d++) {
        g_fdc.drives[d].cyl = 0u;
        g_fdc.drives[d].head = 0u;
        g_fdc.drives[d].sector = 1u;
        g_fdc.drives[d].seek_busy = 0u;
        fdc_sense_push((BYTE)(0xC0u | d), 0u);
    }
    fdc_raise_irq();
}

WASM_EXPORT void fdc_init(void) {
    g_initialized = 0u;
    fdc_ensure_init();
}

WASM_EXPORT BYTE fdc_read_port(WORD port) {
    fdc_ensure_init();
    switch (port) {
        case FDC_PORT_SRA:
        case FDC_PORT_SRB:
            return 0x00u;
        case FDC_PORT_DOR:
            return g_fdc.dor;
        case FDC_PORT_MSR:
            return fdc_compute_msr();
        case FDC_PORT_FIFO:
            return fdc_read_fifo();
        case FDC_PORT_DIR: {
            BYTE drive = (BYTE)(g_fdc.dor & FDC_DOR_DRIVE_MASK);
            return (BYTE)(g_fdc.drives[drive].disk_changed != 0u ? FDC_DIR_DISK_CHANGE : 0x00u);
        }
        default:
            return 0x00u;
    }
}

WASM_EXPORT void fdc_write_port(WORD port, BYTE val) {
    fdc_ensure_init();
    switch (port) {
        case FDC_PORT_DOR: {
            BYTE prev_reset = (BYTE)((g_fdc.dor & FDC_DOR_RESET_N) != 0u);
            BYTE next_reset = (BYTE)((val & FDC_DOR_RESET_N) != 0u);
            g_fdc.dor = val;
            if (prev_reset == 0u && next_reset != 0u) {
                fdc_reset();
            } else if (next_reset == 0u) {
                g_fdc.phase = FDC_PHASE_IDLE;
                g_fdc.cmd = 0u;
                g_fdc.param_expected = 0u;
                g_fdc.param_len = 0u;
                fdc_result_clear();
            }
            break;
        }
        case FDC_PORT_DSR:
            g_fdc.dsr = val;
            if ((val & FDC_DSR_SW_RESET) != 0u) {
                fdc_reset();
            }
            break;
        case FDC_PORT_FIFO:
            if ((g_fdc.dor & FDC_DOR_RESET_N) != 0u) {
                fdc_write_fifo(val);
            }
            break;
        case FDC_PORT_CCR:
            g_fdc.ccr = (BYTE)(val & 0x03u);
            break;
        default:
            break;
    }
}

/* ---- Drive configuration and inspection ---- */

WASM_EXPORT void fdc_drive_set_geometry(BYTE drive, DWORD cyls, DWORD heads, DWORD spt, WORD bps) {
    fdc_ensure_init();
    if (drive >= FDC_MAX_DRIVES) {
        return;
    }
    g_fdc.drives[drive].cyls = (WORD)cyls;
    g_fdc.drives[drive].heads = (BYTE)heads;
    g_fdc.drives[drive].spt = (BYTE)spt;
    g_fdc.drives[drive].bps = bps;
}

WASM_EXPORT void fdc_drive_set_media(BYTE drive, BYTE present, BYTE write_protect, BYTE disk_changed) {
    fdc_ensure_init();
    if (drive >= FDC_MAX_DRIVES) {
        return;
    }
    g_fdc.drives[drive].present = (BYTE)(present != 0u ? 1u : 0u);
    g_fdc.drives[drive].write_protect = (BYTE)(write_protect != 0u ? 1u : 0u);
    g_fdc.drives[drive].disk_changed = (BYTE)(disk_changed != 0u ? 1u : 0u);
}

WASM_EXPORT BYTE fdc_drive_get_cyl(BYTE drive) {
    fdc_ensure_init();
    if (drive >= FDC_MAX_DRIVES) {
        return 0u;
    }
    return g_fdc.drives[drive].cyl;
}

WASM_EXPORT BYTE fdc_drive_get_head(BYTE drive) {
    fdc_ensure_init();
    if (drive >= FDC_MAX_DRIVES) {
        return 0u;
    }
    return g_fdc.drives[drive].head;
}

WASM_EXPORT BYTE fdc_drive_get_sector(BYTE drive) {
    fdc_ensure_init();
    if (drive >= FDC_MAX_DRIVES) {
        return 0u;
    }
    return g_fdc.drives[drive].sector;
}

/* ---- State accessors ---- */

WASM_EXPORT BYTE fdc_get_dor(void)         { fdc_ensure_init(); return g_fdc.dor; }
WASM_EXPORT BYTE fdc_get_dsr(void)         { fdc_ensure_init(); return g_fdc.dsr; }
WASM_EXPORT BYTE fdc_get_ccr(void)         { fdc_ensure_init(); return g_fdc.ccr; }
WASM_EXPORT BYTE fdc_get_msr(void)         { fdc_ensure_init(); return fdc_compute_msr(); }
WASM_EXPORT BYTE fdc_get_phase(void)       { fdc_ensure_init(); return g_fdc.phase; }
WASM_EXPORT BYTE fdc_get_last_cmd(void)    { fdc_ensure_init(); return g_fdc.last_cmd; }
WASM_EXPORT BYTE fdc_get_last_st0(void)    { fdc_ensure_init(); return g_fdc.last_st0; }
WASM_EXPORT BYTE fdc_get_last_st1(void)    { fdc_ensure_init(); return g_fdc.last_st1; }
WASM_EXPORT BYTE fdc_get_last_st2(void)    { fdc_ensure_init(); return g_fdc.last_st2; }
WASM_EXPORT DWORD fdc_get_last_lba(void)   { fdc_ensure_init(); return g_fdc.last_lba; }
WASM_EXPORT BYTE fdc_get_irq_pending(void) { fdc_ensure_init(); return g_fdc.irq_pending; }
WASM_EXPORT void fdc_clear_irq(void)       { fdc_ensure_init(); g_fdc.irq_pending = 0u; }
WASM_EXPORT DWORD fdc_get_irq_count(void)  { fdc_ensure_init(); return g_fdc.irq_count; }
WASM_EXPORT BYTE fdc_get_result_len(void)  { fdc_ensure_init(); return (BYTE)(g_fdc.result_len - g_fdc.result_pos); }
WASM_EXPORT BYTE fdc_get_sense_len(void)   { fdc_ensure_init(); return g_fdc.sense_len; }
WASM_EXPORT BYTE *fdc_get_data_buf_ptr(void) { fdc_ensure_init(); return g_data_buf; }
WASM_EXPORT DWORD fdc_get_data_buf_cap(void) { return FDC_DATA_BUF_CAP; }
WASM_EXPORT BYTE *fdc_get_scratch_ptr(void)  { fdc_ensure_init(); return g_scratch; }
WASM_EXPORT DWORD fdc_get_scratch_cap(void)  { return FDC_SCRATCH_CAP; }

/* ---- Binary state snapshot save/load (72 bytes) ---- */

WASM_EXPORT DWORD fdc_state_size(void) {
    return FDC_STATE_SIZE;
}

WASM_EXPORT DWORD fdc_save_state(BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    BYTE i;
    fdc_ensure_init();
    if (out == NULL || cap < FDC_STATE_SIZE) {
        return 0u;
    }
    fdc_zero_bytes(out, FDC_STATE_SIZE);
    out[pos++] = FDC_STATE_MAGIC0;
    out[pos++] = FDC_STATE_MAGIC1;
    out[pos++] = FDC_STATE_MAGIC2;
    out[pos++] = FDC_STATE_MAGIC3;
    out[pos++] = g_fdc.dor;
    out[pos++] = g_fdc.dsr;
    out[pos++] = g_fdc.ccr;
    out[pos++] = g_fdc.srt_hut;
    out[pos++] = g_fdc.hlt_nd;
    out[pos++] = g_fdc.config_byte;
    out[pos++] = g_fdc.pretrack;
    out[pos++] = g_fdc.lock;
    out[pos++] = g_fdc.eot;
    out[pos++] = g_fdc.phase;
    out[pos++] = g_fdc.cmd;
    out[pos++] = g_fdc.irq_pending;
    out[pos++] = g_fdc.last_st0;
    out[pos++] = g_fdc.last_st1;
    out[pos++] = g_fdc.last_st2;
    out[pos++] = g_fdc.last_cmd;
    for (i = 0u; i < FDC_MAX_DRIVES; i++) {
        out[pos++] = g_fdc.drives[i].cyl;
        out[pos++] = g_fdc.drives[i].head;
        out[pos++] = g_fdc.drives[i].sector;
        out[pos++] = g_fdc.drives[i].present;
        out[pos++] = g_fdc.drives[i].write_protect;
        out[pos++] = g_fdc.drives[i].disk_changed;
        out[pos++] = (BYTE)(g_fdc.drives[i].cyls & 0xFFu);
        out[pos++] = (BYTE)(g_fdc.drives[i].heads);
        out[pos++] = (BYTE)(g_fdc.drives[i].spt);
        out[pos++] = (BYTE)(g_fdc.drives[i].bps & 0xFFu);
        out[pos++] = (BYTE)((g_fdc.drives[i].bps >> 8) & 0xFFu);
    }
    return FDC_STATE_SIZE;
}

WASM_EXPORT DWORD fdc_load_state(const BYTE *in, DWORD len) {
    DWORD pos = 0u;
    BYTE i;
    fdc_ensure_init();
    if (in == NULL || len < FDC_STATE_SIZE) {
        return 0u;
    }
    if (in[0] != FDC_STATE_MAGIC0 || in[1] != FDC_STATE_MAGIC1 ||
        in[2] != FDC_STATE_MAGIC2 || in[3] != FDC_STATE_MAGIC3) {
        return 0u;
    }
    pos = 4u;
    g_fdc.dor = in[pos++];
    g_fdc.dsr = in[pos++];
    g_fdc.ccr = in[pos++];
    g_fdc.srt_hut = in[pos++];
    g_fdc.hlt_nd = in[pos++];
    g_fdc.config_byte = in[pos++];
    g_fdc.pretrack = in[pos++];
    g_fdc.lock = in[pos++];
    g_fdc.eot = in[pos++];
    g_fdc.phase = in[pos++];
    g_fdc.cmd = in[pos++];
    g_fdc.irq_pending = in[pos++];
    g_fdc.last_st0 = in[pos++];
    g_fdc.last_st1 = in[pos++];
    g_fdc.last_st2 = in[pos++];
    g_fdc.last_cmd = in[pos++];
    for (i = 0u; i < FDC_MAX_DRIVES; i++) {
        g_fdc.drives[i].cyl = in[pos++];
        g_fdc.drives[i].head = in[pos++];
        g_fdc.drives[i].sector = in[pos++];
        g_fdc.drives[i].present = in[pos++];
        g_fdc.drives[i].write_protect = in[pos++];
        g_fdc.drives[i].disk_changed = in[pos++];
        g_fdc.drives[i].cyls = (WORD)in[pos++];
        g_fdc.drives[i].heads = in[pos++];
        g_fdc.drives[i].spt = in[pos++];
        g_fdc.drives[i].bps = (WORD)in[pos] | (WORD)((WORD)in[pos + 1u] << 8);
        pos += 2u;
    }
    return 1u;
}
