/*
 * Standalone freestanding wasm32 ATA/ATAPI IDE PIO taskfile state machine
 * and 512-byte IDENTIFY DEVICE (0xEC) builder/parser/checksum codec.
 *
 * Specifications and origins:
 *   - vibeOS rust/crates/vibe-dev/src/ide.rs (primary IDE channel taskfile
 *     on ports 0x1F0..0x1F7, control/alt-status 0x3F6, drive address 0x3F7,
 *     HOB 48-bit register latching, CHS/LBA28/LBA48 address math, PIO
 *     transfer state machine, and IDENTIFY DEVICE word layout).
 *   - ATA/ATAPI Command Set (ACS-3 / ACS-4):
 *       Status register bits (BSY, DRDY, DF, DSC, DRQ, CORR, IDX, ERR)
 *       Error register bits (BBK, UNC, MC, IDNF, MCR, ABRT, TK0NF, AMNF)
 *       IDENTIFY DEVICE (0xEC) word 255 signature (0xA5) and mod-256 checksum
 *       Standard ATA/ATAPI command opcode name table.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module version & static buffers ---- */

#define IDE_MODULE_VERSION              0x00010001u
#define IDE_SECTOR_SIZE                 512u
#define IDE_SCRATCH_SIZE                4096u
#define IDE_OUT_SIZE                    4096u
#define IDE_MAX_DRIVES                  2u

/* Standard primary IDE I/O ports */
#define IDE_PRIMARY_BASE                0x01F0u
#define IDE_PRIMARY_CTRL                0x03F6u
#define IDE_PRIMARY_ADDR                0x03F7u
#define IDE_PRIMARY_IRQ                 14u

/* Status register bits (0x1F7 read / 0x3F6 alt-status read) */
#define IDE_SR_BSY                      0x80u
#define IDE_SR_DRDY                     0x40u
#define IDE_SR_DF                       0x20u
#define IDE_SR_DSC                      0x10u
#define IDE_SR_DRQ                      0x08u
#define IDE_SR_CORR                     0x04u
#define IDE_SR_IDX                      0x02u
#define IDE_SR_ERR                      0x01u

/* Error register bits (0x1F1 read when HOB=0) */
#define IDE_ER_BBK                      0x80u
#define IDE_ER_UNC                      0x40u
#define IDE_ER_MC                       0x20u
#define IDE_ER_IDNF                     0x10u
#define IDE_ER_MCR                      0x08u
#define IDE_ER_ABRT                     0x04u
#define IDE_ER_TK0NF                    0x02u
#define IDE_ER_AMNF                     0x01u

/* Device control register bits (0x3F6 write) */
#define IDE_CTL_HOB                     0x80u
#define IDE_CTL_SRST                    0x04u
#define IDE_CTL_NIEN                    0x02u

/* Drive/Head register bits (0x1F6) */
#define IDE_DH_LBA                      0x40u
#define IDE_DH_DEV                      0x10u
#define IDE_DH_HEAD_MASK                0x0Fu

/* PIO transfer directions */
#define IDE_DIR_NONE                    0u
#define IDE_DIR_READ                    1u
#define IDE_DIR_WRITE                   2u

/* IDENTIFY DEVICE constants */
#define IDE_IDENTIFY_CHECKSUM_SIG       0xA5u
#define IDE_IDENTIFY_INFO_SIZE          128u
#define IDE_MAX_SERIAL_LEN              20u
#define IDE_MAX_FW_LEN                  8u
#define IDE_MAX_MODEL_LEN               40u
#define IDE_MAX_LBA28                   0x0FFFFFFFu
#define IDE_MAX_LBA48                   0x0000FFFFFFFFFFFFULL

/* Status / error return codes */
#define IDE_OK                          0
#define IDE_ERR_NULL                    (-1)
#define IDE_ERR_SIZE                    (-2)
#define IDE_ERR_BAD_SLOT                (-3)
#define IDE_ERR_NO_DRIVE                (-4)
#define IDE_ERR_BAD_PARAM               (-5)

/* Static scratch and output buffers */
static BYTE g_ide_scratch[IDE_SCRATCH_SIZE];
static BYTE g_ide_out[IDE_OUT_SIZE];

/* ---- Freestanding memory & string helpers (no libc imports) ---- */

INTERNAL void mem_zero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void mem_copy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL DWORD cstr_len(const char *s) {
    DWORD n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL DWORD cstr_copy(BYTE *dst, DWORD cap, const char *src) {
    DWORD n = 0u;
    if (dst == NULL || cap == 0u || src == NULL) {
        return 0u;
    }
    while (src[n] != '\0' && n + 1u < cap) {
        dst[n] = (BYTE)src[n];
        n++;
    }
    dst[n] = 0u;
    return n;
}

INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void write_le64(BYTE *p, QWORD v) {
    DWORD lo = (DWORD)(v & 0xFFFFFFFFULL);
    DWORD hi = (DWORD)(v >> 32);
    write_le32(p, lo);
    write_le32(p + 4, hi);
}

/* ---- Drive and controller state ---- */

typedef struct IdeDrive {
    BYTE  present;
    BYTE  read_only;
    BYTE  reserved0;
    BYTE  reserved1;
    QWORD total_sectors;
    DWORD cylinders;
    DWORD heads;
    DWORD spt;
    DWORD cur_cylinders;
    DWORD cur_heads;
    DWORD cur_spt;
    DWORD multiple;
    DWORD max_multiple;
    INT32 mwdma_mode;
    INT32 udma_mode;
    BYTE  serial[IDE_MAX_SERIAL_LEN + 1u];
    BYTE  firmware[IDE_MAX_FW_LEN + 1u];
    BYTE  model[IDE_MAX_MODEL_LEN + 1u];
} IdeDrive;

typedef struct IdeState {
    IdeDrive drives[IDE_MAX_DRIVES];

    /* Taskfile current registers */
    BYTE  features;
    BYTE  error;
    BYTE  sector_count;
    BYTE  lba_low;
    BYTE  lba_mid;
    BYTE  lba_high;
    BYTE  drive_head;
    BYTE  status;
    BYTE  control;
    BYTE  last_cmd;

    /* Taskfile HOB (high-order byte) shadow registers for 48-bit LBA */
    BYTE  hob_features;
    BYTE  hob_sector_count;
    BYTE  hob_lba_low;
    BYTE  hob_lba_mid;
    BYTE  hob_lba_high;

    /* Interrupt and PIO transfer state */
    BYTE  irq_pending;
    BYTE  irq_asserted_count_lo;
    BYTE  transfer_ext;
    BYTE  lba_mode;
    BYTE  pio_dir;
    BYTE  reserved;
    DWORD irq_count;
    DWORD pio_offset;
    DWORD pio_length;
    DWORD remaining;
    DWORD chunk;
    QWORD xfer_lba;
    BYTE  pio_buf[IDE_SECTOR_SIZE];
} IdeState;

static IdeState g_ide;

/* ---- Internal geometry and ATA string helpers ---- */

INTERNAL void calc_chs_geometry(QWORD total, DWORD *out_c, DWORD *out_h, DWORD *out_s) {
    DWORD cyls;
    DWORD heads;
    DWORD spt;

    if (total == 0ULL) {
        *out_c = 1u;
        *out_h = 1u;
        *out_s = 1u;
        return;
    }
    if (total < (QWORD)(16u * 63u)) {
        spt = (DWORD)total;
        if (spt < 1u) {
            spt = 1u;
        }
        if (spt > 63u) {
            spt = 63u;
        }
        heads = (DWORD)(total / (QWORD)spt);
        if (heads < 1u) {
            heads = 1u;
        }
        if (heads > 16u) {
            heads = 16u;
        }
        cyls = (DWORD)(total / ((QWORD)heads * (QWORD)spt));
        if (cyls < 1u) {
            cyls = 1u;
        }
        *out_c = cyls;
        *out_h = heads;
        *out_s = spt;
        return;
    }
    cyls = (DWORD)(total / (QWORD)(16u * 63u));
    if (cyls < 1u) {
        cyls = 1u;
    }
    if (cyls > 16383u) {
        cyls = 16383u;
    }
    *out_c = cyls;
    *out_h = 16u;
    *out_s = 63u;
}

INTERNAL void copy_ascii_padded(BYTE *dst, DWORD max_len, const BYTE *src, DWORD src_len) {
    DWORD i;
    DWORD n = src_len;
    if (n > max_len) {
        n = max_len;
    }
    for (i = 0u; i < max_len; i++) {
        dst[i] = 0u;
    }
    if (src != NULL) {
        for (i = 0u; i < n && src[i] != 0u; i++) {
            dst[i] = src[i];
        }
    }
    dst[max_len] = 0u;
}

INTERNAL DWORD selected_slot(void) {
    return ((g_ide.drive_head & IDE_DH_DEV) != 0u) ? 1u : 0u;
}

INTERNAL BYTE has_selected_drive(void) {
    return g_ide.drives[selected_slot()].present;
}

INTERNAL void raise_irq(void) {
    g_ide.irq_pending = 1u;
    if ((g_ide.control & IDE_CTL_NIEN) == 0u) {
        g_ide.irq_count++;
    }
}

/* ---- ATA/ATAPI command table (ACS-3 / ACS-4) ---- */

#define IDE_CMD_FLAG_48BIT   0x01u
#define IDE_CMD_FLAG_DMA     0x02u
#define IDE_CMD_FLAG_PIO     0x04u

typedef struct IdeCmdEntry {
    BYTE        opcode;
    BYTE        flags;
    const char *name;
} IdeCmdEntry;

static const IdeCmdEntry g_ide_cmd_table[] = {
    { 0x00u, 0x00u,             "NOP" },
    { 0x08u, 0x00u,             "DEVICE RESET" },
    { 0x10u, 0x00u,             "RECALIBRATE" },
    { 0x20u, IDE_CMD_FLAG_PIO,  "READ SECTORS" },
    { 0x21u, IDE_CMD_FLAG_PIO,  "READ SECTORS (NO RETRY)" },
    { 0x24u, IDE_CMD_FLAG_48BIT | IDE_CMD_FLAG_PIO, "READ SECTORS EXT" },
    { 0x25u, IDE_CMD_FLAG_48BIT | IDE_CMD_FLAG_DMA, "READ DMA EXT" },
    { 0x27u, IDE_CMD_FLAG_48BIT, "READ NATIVE MAX ADDRESS EXT" },
    { 0x29u, IDE_CMD_FLAG_48BIT | IDE_CMD_FLAG_PIO, "READ MULTIPLE EXT" },
    { 0x2Fu, IDE_CMD_FLAG_48BIT | IDE_CMD_FLAG_PIO, "READ LOG EXT" },
    { 0x30u, IDE_CMD_FLAG_PIO,  "WRITE SECTORS" },
    { 0x31u, IDE_CMD_FLAG_PIO,  "WRITE SECTORS (NO RETRY)" },
    { 0x34u, IDE_CMD_FLAG_48BIT | IDE_CMD_FLAG_PIO, "WRITE SECTORS EXT" },
    { 0x35u, IDE_CMD_FLAG_48BIT | IDE_CMD_FLAG_DMA, "WRITE DMA EXT" },
    { 0x37u, IDE_CMD_FLAG_48BIT, "SET MAX ADDRESS EXT" },
    { 0x39u, IDE_CMD_FLAG_48BIT | IDE_CMD_FLAG_PIO, "WRITE MULTIPLE EXT" },
    { 0x3Fu, IDE_CMD_FLAG_48BIT | IDE_CMD_FLAG_PIO, "WRITE LOG EXT" },
    { 0x40u, 0x00u,             "READ VERIFY SECTORS" },
    { 0x41u, 0x00u,             "READ VERIFY SECTORS (NO RETRY)" },
    { 0x42u, IDE_CMD_FLAG_48BIT, "READ VERIFY SECTORS EXT" },
    { 0x50u, 0x00u,             "FORMAT TRACK" },
    { 0x60u, IDE_CMD_FLAG_48BIT | IDE_CMD_FLAG_DMA, "READ FPDMA QUEUED" },
    { 0x61u, IDE_CMD_FLAG_48BIT | IDE_CMD_FLAG_DMA, "WRITE FPDMA QUEUED" },
    { 0x70u, 0x00u,             "SEEK" },
    { 0x90u, 0x00u,             "EXECUTE DEVICE DIAGNOSTIC" },
    { 0x91u, 0x00u,             "INITIALIZE DEVICE PARAMETERS" },
    { 0xA0u, IDE_CMD_FLAG_PIO,  "PACKET" },
    { 0xA1u, IDE_CMD_FLAG_PIO,  "IDENTIFY PACKET DEVICE" },
    { 0xB0u, 0x00u,             "SMART" },
    { 0xC4u, IDE_CMD_FLAG_PIO,  "READ MULTIPLE" },
    { 0xC5u, IDE_CMD_FLAG_PIO,  "WRITE MULTIPLE" },
    { 0xC6u, 0x00u,             "SET MULTIPLE MODE" },
    { 0xC7u, IDE_CMD_FLAG_DMA,  "READ DMA QUEUED" },
    { 0xC8u, IDE_CMD_FLAG_DMA,  "READ DMA" },
    { 0xC9u, IDE_CMD_FLAG_DMA,  "READ DMA (NO RETRY)" },
    { 0xCAu, IDE_CMD_FLAG_DMA,  "WRITE DMA" },
    { 0xCBu, IDE_CMD_FLAG_DMA,  "WRITE DMA (NO RETRY)" },
    { 0xE0u, 0x00u,             "STANDBY IMMEDIATE" },
    { 0xE1u, 0x00u,             "IDLE IMMEDIATE" },
    { 0xE2u, 0x00u,             "STANDBY" },
    { 0xE3u, 0x00u,             "IDLE" },
    { 0xE4u, IDE_CMD_FLAG_PIO,  "READ BUFFER" },
    { 0xE5u, 0x00u,             "CHECK POWER MODE" },
    { 0xE6u, 0x00u,             "SLEEP" },
    { 0xE7u, 0x00u,             "FLUSH CACHE" },
    { 0xE8u, IDE_CMD_FLAG_PIO,  "WRITE BUFFER" },
    { 0xEAu, IDE_CMD_FLAG_48BIT, "FLUSH CACHE EXT" },
    { 0xECu, IDE_CMD_FLAG_PIO,  "IDENTIFY DEVICE" },
    { 0xEFu, 0x00u,             "SET FEATURES" },
    { 0xF1u, 0x00u,             "SECURITY SET PASSWORD" },
    { 0xF2u, 0x00u,             "SECURITY UNLOCK" },
    { 0xF3u, 0x00u,             "SECURITY ERASE PREPARE" },
    { 0xF4u, 0x00u,             "SECURITY ERASE UNIT" },
    { 0xF5u, 0x00u,             "SECURITY FREEZE LOCK" },
    { 0xF6u, 0x00u,             "SECURITY DISABLE PASSWORD" },
    { 0xF8u, 0x00u,             "READ NATIVE MAX ADDRESS" },
    { 0xF9u, 0x00u,             "SET MAX ADDRESS" }
};

#define IDE_CMD_TABLE_LEN ((DWORD)(sizeof(g_ide_cmd_table) / sizeof(g_ide_cmd_table[0])))

INTERNAL const IdeCmdEntry *find_cmd_entry(BYTE opcode) {
    DWORD i;
    BYTE lookup = opcode;
    if ((opcode & 0xF0u) == 0x10u) {
        lookup = 0x10u;
    }
    for (i = 0u; i < IDE_CMD_TABLE_LEN; i++) {
        if (g_ide_cmd_table[i].opcode == lookup) {
            return &g_ide_cmd_table[i];
        }
    }
    return NULL;
}

/* ---- IDENTIFY DEVICE (0xEC) codec ---- */

WASM_EXPORT INT32 ide_ata_string_encode(
    BYTE *out_bytes,
    DWORD word_count,
    const BYTE *ascii,
    DWORD ascii_len
) {
    DWORD i;
    if (out_bytes == NULL || word_count == 0u) {
        return IDE_ERR_NULL;
    }
    for (i = 0u; i < word_count; i++) {
        DWORD idx0 = i * 2u;
        DWORD idx1 = idx0 + 1u;
        BYTE hi = 0x20u;
        BYTE lo = 0x20u;
        if (ascii != NULL && idx0 < ascii_len && ascii[idx0] != 0u) {
            hi = ascii[idx0];
        }
        if (ascii != NULL && idx1 < ascii_len && ascii[idx1] != 0u) {
            lo = ascii[idx1];
        }
        /* Little-endian word with first char in high byte => [lo, hi] in bytes */
        out_bytes[idx0] = lo;
        out_bytes[idx1] = hi;
    }
    return (INT32)(word_count * 2u);
}

WASM_EXPORT INT32 ide_ata_string_decode(
    const BYTE *in_bytes,
    DWORD word_count,
    BYTE *out_ascii,
    DWORD out_cap
) {
    DWORD i;
    DWORD total = word_count * 2u;
    DWORD len = 0u;
    if (in_bytes == NULL || out_ascii == NULL || out_cap == 0u) {
        return IDE_ERR_NULL;
    }
    for (i = 0u; i < word_count; i++) {
        DWORD idx0 = i * 2u;
        DWORD idx1 = idx0 + 1u;
        BYTE hi = in_bytes[idx1];
        BYTE lo = in_bytes[idx0];
        if (len + 1u < out_cap) {
            out_ascii[len++] = hi;
        }
        if (len + 1u < out_cap) {
            out_ascii[len++] = lo;
        }
    }
    if (len > total) {
        len = total;
    }
    while (len > 0u && (out_ascii[len - 1u] == 0x20u || out_ascii[len - 1u] == 0u)) {
        len--;
    }
    out_ascii[len] = 0u;
    return (INT32)len;
}

WASM_EXPORT BYTE ide_identify_checksum_compute(const BYTE *id512) {
    DWORD i;
    BYTE sum = IDE_IDENTIFY_CHECKSUM_SIG;
    if (id512 == NULL) {
        return 0u;
    }
    for (i = 0u; i < 510u; i++) {
        sum = (BYTE)(sum + id512[i]);
    }
    return (BYTE)(0u - sum);
}

WASM_EXPORT INT32 ide_identify_checksum_apply(BYTE *id512) {
    BYTE csum;
    if (id512 == NULL) {
        return IDE_ERR_NULL;
    }
    id512[510] = IDE_IDENTIFY_CHECKSUM_SIG;
    csum = ide_identify_checksum_compute(id512);
    id512[511] = csum;
    return (INT32)csum;
}

WASM_EXPORT INT32 ide_identify_checksum_verify(const BYTE *id512) {
    DWORD i;
    BYTE sum = 0u;
    if (id512 == NULL) {
        return 0;
    }
    if (id512[510] != IDE_IDENTIFY_CHECKSUM_SIG) {
        return 0;
    }
    for (i = 0u; i < IDE_SECTOR_SIZE; i++) {
        sum = (BYTE)(sum + id512[i]);
    }
    return (sum == 0u) ? 1 : 0;
}

INTERNAL void set_id_word(BYTE *id512, DWORD word_idx, WORD val) {
    write_le16(id512 + (word_idx * 2u), val);
}

INTERNAL WORD get_id_word(const BYTE *id512, DWORD word_idx) {
    return read_le16(id512 + (word_idx * 2u));
}

WASM_EXPORT INT32 ide_identify_build(DWORD slot, BYTE *out512) {
    const IdeDrive *d;
    QWORD lba28;
    QWORD cur_cap;
    QWORD lba48;
    WORD mwdma_w;
    WORD udma_w;

    if (out512 == NULL) {
        return IDE_ERR_NULL;
    }
    if (slot >= IDE_MAX_DRIVES) {
        return IDE_ERR_BAD_SLOT;
    }
    d = &g_ide.drives[slot];
    if (!d->present) {
        return IDE_ERR_NO_DRIVE;
    }

    mem_zero(out512, IDE_SECTOR_SIZE);

    lba28 = d->total_sectors;
    if (lba28 > (QWORD)IDE_MAX_LBA28) {
        lba28 = (QWORD)IDE_MAX_LBA28;
    }
    cur_cap = (QWORD)d->cur_cylinders * (QWORD)d->cur_heads * (QWORD)d->cur_spt;
    if (cur_cap > lba28) {
        cur_cap = lba28;
    }
    lba48 = d->total_sectors;
    if (lba48 > IDE_MAX_LBA48) {
        lba48 = IDE_MAX_LBA48;
    }

    set_id_word(out512, 0u, 0x0040u); /* non-removable fixed ATA disk */
    set_id_word(out512, 1u, (WORD)((d->cylinders > 16383u) ? 16383u : d->cylinders));
    set_id_word(out512, 3u, (WORD)(d->heads & 0xFFFFu));
    set_id_word(out512, 6u, (WORD)(d->spt & 0xFFFFu));

    ide_ata_string_encode(out512 + (10u * 2u), 10u, d->serial, IDE_MAX_SERIAL_LEN);
    set_id_word(out512, 20u, 0x0003u); /* dual-ported multi-sector buffer */
    set_id_word(out512, 21u, 512u);    /* buffer size in 512-byte sectors */
    set_id_word(out512, 22u, 4u);      /* ECC bytes */
    ide_ata_string_encode(out512 + (23u * 2u), 4u, d->firmware, IDE_MAX_FW_LEN);
    ide_ata_string_encode(out512 + (27u * 2u), 20u, d->model, IDE_MAX_MODEL_LEN);

    set_id_word(out512, 47u, (WORD)(0x8000u | (d->max_multiple & 0xFFu)));
    set_id_word(out512, 48u, 0x0001u); /* trusted computing / dword IO */
    set_id_word(out512, 49u, 0x0300u); /* bit 9: LBA, bit 8: DMA */
    set_id_word(out512, 51u, 0x0200u); /* PIO data transfer cycle timing mode 2 */
    set_id_word(out512, 53u, 0x0007u); /* words 54-58, 64-70, 88 valid */

    set_id_word(out512, 54u, (WORD)((d->cur_cylinders > 16383u) ? 16383u : d->cur_cylinders));
    set_id_word(out512, 55u, (WORD)(d->cur_heads & 0xFFFFu));
    set_id_word(out512, 56u, (WORD)(d->cur_spt & 0xFFFFu));
    set_id_word(out512, 57u, (WORD)(cur_cap & 0xFFFFu));
    set_id_word(out512, 58u, (WORD)((cur_cap >> 16) & 0xFFFFu));

    if (d->multiple > 0u) {
        set_id_word(out512, 59u, (WORD)(0x0100u | (d->multiple & 0xFFu)));
    }

    set_id_word(out512, 60u, (WORD)(lba28 & 0xFFFFu));
    set_id_word(out512, 61u, (WORD)((lba28 >> 16) & 0xFFFFu));

    mwdma_w = 0x0007u; /* MWDMA modes 0..2 supported */
    if (d->mwdma_mode >= 0 && d->mwdma_mode <= 2) {
        mwdma_w |= (WORD)(0x0100u << (DWORD)d->mwdma_mode);
    }
    set_id_word(out512, 63u, mwdma_w);

    set_id_word(out512, 64u, 0x0003u); /* PIO modes 3 and 4 supported */
    set_id_word(out512, 65u, 120u);
    set_id_word(out512, 66u, 120u);
    set_id_word(out512, 67u, 120u);
    set_id_word(out512, 68u, 120u);

    set_id_word(out512, 80u, 0x007Eu); /* ATA/ATAPI-1..6 major version */
    set_id_word(out512, 82u, 0x4000u); /* NOP supported */
    set_id_word(out512, 83u, 0x6400u); /* bit 10: 48-bit LBA supported */
    set_id_word(out512, 84u, 0x4000u);
    set_id_word(out512, 85u, 0x4000u);
    set_id_word(out512, 86u, 0x2400u); /* bit 10: 48-bit LBA enabled */
    set_id_word(out512, 87u, 0x4000u);

    udma_w = 0x003Fu; /* UDMA modes 0..5 supported */
    if (d->udma_mode >= 0 && d->udma_mode <= 5) {
        udma_w |= (WORD)(0x0100u << (DWORD)d->udma_mode);
    }
    set_id_word(out512, 88u, udma_w);
    set_id_word(out512, 93u, 0x6001u); /* hardware reset result */

    /* Words 100..103: maximum user LBA for 48-bit Address feature set */
    set_id_word(out512, 100u, (WORD)(lba48 & 0xFFFFu));
    set_id_word(out512, 101u, (WORD)((lba48 >> 16) & 0xFFFFu));
    set_id_word(out512, 102u, (WORD)((lba48 >> 32) & 0xFFFFu));
    set_id_word(out512, 103u, (WORD)((lba48 >> 48) & 0xFFFFu));

    /* Word 255: integrity signature (0xA5) + mod-256 checksum */
    ide_identify_checksum_apply(out512);
    return (INT32)IDE_SECTOR_SIZE;
}

WASM_EXPORT DWORD ide_identify_get_lba28(const BYTE *id512) {
    if (id512 == NULL) {
        return 0u;
    }
    return (DWORD)get_id_word(id512, 60u) | ((DWORD)get_id_word(id512, 61u) << 16);
}

WASM_EXPORT QWORD ide_identify_get_lba48(const BYTE *id512) {
    if (id512 == NULL) {
        return 0ULL;
    }
    return (QWORD)get_id_word(id512, 100u)
         | ((QWORD)get_id_word(id512, 101u) << 16)
         | ((QWORD)get_id_word(id512, 102u) << 32)
         | ((QWORD)get_id_word(id512, 103u) << 48);
}

WASM_EXPORT WORD ide_identify_get_capabilities(const BYTE *id512) {
    if (id512 == NULL) {
        return 0u;
    }
    return get_id_word(id512, 49u);
}

WASM_EXPORT INT32 ide_identify_get_serial(const BYTE *id512, BYTE *out, DWORD cap) {
    if (id512 == NULL) {
        return IDE_ERR_NULL;
    }
    return ide_ata_string_decode(id512 + (10u * 2u), 10u, out, cap);
}

WASM_EXPORT INT32 ide_identify_get_firmware(const BYTE *id512, BYTE *out, DWORD cap) {
    if (id512 == NULL) {
        return IDE_ERR_NULL;
    }
    return ide_ata_string_decode(id512 + (23u * 2u), 4u, out, cap);
}

WASM_EXPORT INT32 ide_identify_get_model(const BYTE *id512, BYTE *out, DWORD cap) {
    if (id512 == NULL) {
        return IDE_ERR_NULL;
    }
    return ide_ata_string_decode(id512 + (27u * 2u), 20u, out, cap);
}

WASM_EXPORT INT32 ide_identify_parse(const BYTE *id512, BYTE *out_info, DWORD out_cap) {
    DWORD lba28;
    QWORD lba48;
    QWORD total;
    WORD caps;
    WORD w83;
    WORD w47;
    WORD w59;
    BYTE lba48_sup;

    if (id512 == NULL || out_info == NULL) {
        return IDE_ERR_NULL;
    }
    if (out_cap < IDE_IDENTIFY_INFO_SIZE) {
        return IDE_ERR_SIZE;
    }

    mem_zero(out_info, IDE_IDENTIFY_INFO_SIZE);

    lba28 = ide_identify_get_lba28(id512);
    lba48 = ide_identify_get_lba48(id512);
    caps = get_id_word(id512, 49u);
    w83 = get_id_word(id512, 83u);
    w47 = get_id_word(id512, 47u);
    w59 = get_id_word(id512, 59u);
    lba48_sup = ((w83 & 0x0400u) != 0u) ? 1u : 0u;
    total = (lba48_sup && lba48 > 0ULL) ? lba48 : (QWORD)lba28;

    write_le64(out_info + 0u, total);
    write_le32(out_info + 8u, lba28);
    write_le64(out_info + 12u, lba48);
    write_le16(out_info + 20u, get_id_word(id512, 1u));
    write_le16(out_info + 22u, get_id_word(id512, 3u));
    write_le16(out_info + 24u, get_id_word(id512, 6u));
    write_le16(out_info + 26u, get_id_word(id512, 54u));
    write_le16(out_info + 28u, get_id_word(id512, 55u));
    write_le16(out_info + 30u, get_id_word(id512, 56u));
    write_le16(out_info + 32u, caps);
    write_le16(out_info + 34u, w83);
    write_le16(out_info + 36u, (WORD)(w47 & 0x00FFu));
    write_le16(out_info + 38u, ((w59 & 0x0100u) != 0u) ? (WORD)(w59 & 0x00FFu) : 0u);
    write_le16(out_info + 40u, get_id_word(id512, 63u));
    write_le16(out_info + 42u, get_id_word(id512, 88u));
    out_info[44] = ((caps & 0x0200u) != 0u) ? 1u : 0u;
    out_info[45] = ((caps & 0x0100u) != 0u) ? 1u : 0u;
    out_info[46] = lba48_sup;
    out_info[47] = (BYTE)(ide_identify_checksum_verify(id512) ? 1u : 0u);

    ide_ata_string_decode(id512 + (10u * 2u), 10u, out_info + 48u, 21u);
    ide_ata_string_decode(id512 + (23u * 2u), 4u, out_info + 69u, 9u);
    ide_ata_string_decode(id512 + (27u * 2u), 20u, out_info + 78u, 41u);

    return (INT32)IDE_IDENTIFY_INFO_SIZE;
}

/* ---- Addressing helpers ---- */

WASM_EXPORT QWORD ide_compute_chs_lba(
    DWORD cyl,
    DWORD head,
    DWORD sec,
    DWORD heads,
    DWORD spt
) {
    if (sec == 0u || heads == 0u || spt == 0u) {
        return 0xFFFFFFFFFFFFFFFFULL;
    }
    return ((QWORD)cyl * (QWORD)heads + (QWORD)head) * (QWORD)spt + (QWORD)(sec - 1u);
}

WASM_EXPORT DWORD ide_compute_lba28(
    BYTE drive_head,
    BYTE lba_low,
    BYTE lba_mid,
    BYTE lba_high
) {
    return ((DWORD)(drive_head & 0x0Fu) << 24)
         | ((DWORD)lba_high << 16)
         | ((DWORD)lba_mid << 8)
         | (DWORD)lba_low;
}

WASM_EXPORT QWORD ide_compute_lba48(void) {
    return (QWORD)g_ide.lba_low
         | ((QWORD)g_ide.lba_mid << 8)
         | ((QWORD)g_ide.lba_high << 16)
         | ((QWORD)g_ide.hob_lba_low << 24)
         | ((QWORD)g_ide.hob_lba_mid << 32)
         | ((QWORD)g_ide.hob_lba_high << 40);
}

WASM_EXPORT DWORD ide_get_sector_count28(void) {
    return (g_ide.sector_count == 0u) ? 256u : (DWORD)g_ide.sector_count;
}

WASM_EXPORT DWORD ide_get_sector_count48(void) {
    DWORD n = ((DWORD)g_ide.hob_sector_count << 8) | (DWORD)g_ide.sector_count;
    return (n == 0u) ? 65536u : n;
}

INTERNAL QWORD resolve_address28(const IdeDrive *d, BYTE *out_is_lba) {
    if ((g_ide.drive_head & IDE_DH_LBA) != 0u) {
        *out_is_lba = 1u;
        return (QWORD)ide_compute_lba28(
            g_ide.drive_head,
            g_ide.lba_low,
            g_ide.lba_mid,
            g_ide.lba_high
        );
    }
    *out_is_lba = 0u;
    return ide_compute_chs_lba(
        ((DWORD)g_ide.lba_high << 8) | (DWORD)g_ide.lba_mid,
        (DWORD)(g_ide.drive_head & IDE_DH_HEAD_MASK),
        (DWORD)g_ide.lba_low,
        d->cur_heads,
        d->cur_spt
    );
}

INTERNAL void regs_from_lba(QWORD lba, BYTE is_lba, BYTE is_ext) {
    DWORD heads;
    DWORD spt;
    DWORD slot;
    if (is_ext) {
        g_ide.lba_low = (BYTE)(lba & 0xFFu);
        g_ide.lba_mid = (BYTE)((lba >> 8) & 0xFFu);
        g_ide.lba_high = (BYTE)((lba >> 16) & 0xFFu);
        g_ide.hob_lba_low = (BYTE)((lba >> 24) & 0xFFu);
        g_ide.hob_lba_mid = (BYTE)((lba >> 32) & 0xFFu);
        g_ide.hob_lba_high = (BYTE)((lba >> 40) & 0xFFu);
        return;
    }
    if (is_lba) {
        DWORD l = (DWORD)(lba & 0x0FFFFFFFULL);
        g_ide.lba_low = (BYTE)(l & 0xFFu);
        g_ide.lba_mid = (BYTE)((l >> 8) & 0xFFu);
        g_ide.lba_high = (BYTE)((l >> 16) & 0xFFu);
        g_ide.drive_head = (BYTE)((g_ide.drive_head & 0xF0u) | ((l >> 24) & 0x0Fu));
        return;
    }
    slot = selected_slot();
    heads = g_ide.drives[slot].cur_heads;
    spt = g_ide.drives[slot].cur_spt;
    if (heads == 0u) {
        heads = 1u;
    }
    if (spt == 0u) {
        spt = 1u;
    }
    {
        QWORD sec = (lba % (QWORD)spt) + 1ULL;
        QWORD tmp = lba / (QWORD)spt;
        QWORD head = tmp % (QWORD)heads;
        QWORD cyl = tmp / (QWORD)heads;
        g_ide.lba_low = (BYTE)(sec & 0xFFu);
        g_ide.lba_mid = (BYTE)(cyl & 0xFFu);
        g_ide.lba_high = (BYTE)((cyl >> 8) & 0xFFu);
        g_ide.drive_head = (BYTE)((g_ide.drive_head & 0xF0u) | (head & 0x0Fu));
    }
}

/* ---- Taskfile command execution ---- */

INTERNAL void cmd_abort(BYTE err) {
    g_ide.pio_dir = IDE_DIR_NONE;
    g_ide.pio_offset = 0u;
    g_ide.pio_length = 0u;
    g_ide.remaining = 0u;
    g_ide.error = err;
    g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC | IDE_SR_ERR);
    raise_irq();
}

INTERNAL void execute_command(BYTE cmd) {
    DWORD slot;
    IdeDrive *d;
    DWORD count28;

    g_ide.last_cmd = cmd;
    g_ide.error = 0u;

    /* EXECUTE DEVICE DIAGNOSTIC responds even when no drive is attached */
    if (cmd == 0x90u) {
        g_ide.pio_dir = IDE_DIR_NONE;
        g_ide.error = 0x01u;
        g_ide.sector_count = 0x01u;
        g_ide.lba_low = 0x01u;
        g_ide.lba_mid = 0x00u;
        g_ide.lba_high = 0x00u;
        g_ide.drive_head = 0x00u;
        g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC);
        raise_irq();
        return;
    }

    slot = selected_slot();
    d = &g_ide.drives[slot];
    if (!d->present) {
        g_ide.status = 0u;
        g_ide.error = IDE_ER_ABRT;
        return;
    }

    g_ide.transfer_ext = 0u;
    count28 = ide_get_sector_count28();

    switch (cmd) {
        case 0xECu: /* IDENTIFY DEVICE */
            ide_identify_build(slot, g_ide.pio_buf);
            g_ide.pio_offset = 0u;
            g_ide.pio_length = IDE_SECTOR_SIZE;
            g_ide.remaining = 0u;
            g_ide.chunk = 1u;
            g_ide.pio_dir = IDE_DIR_READ;
            g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC | IDE_SR_DRQ);
            raise_irq();
            return;

        case 0x20u: /* READ SECTORS */
        case 0x21u: /* READ SECTORS (no retry) */
        case 0xC4u: /* READ MULTIPLE */
        case 0x30u: /* WRITE SECTORS */
        case 0x31u: /* WRITE SECTORS (no retry) */
        case 0xC5u: { /* WRITE MULTIPLE */
            BYTE is_lba = 0u;
            QWORD lba = resolve_address28(d, &is_lba);
            if (lba == 0xFFFFFFFFFFFFFFFFULL || lba + (QWORD)count28 > d->total_sectors) {
                cmd_abort(IDE_ER_IDNF);
                return;
            }
            g_ide.xfer_lba = lba;
            g_ide.lba_mode = is_lba;
            g_ide.remaining = count28;
            g_ide.chunk = (cmd == 0xC4u || cmd == 0xC5u)
                ? ((d->multiple > 0u) ? d->multiple : 1u)
                : 1u;
            g_ide.pio_offset = 0u;
            g_ide.pio_length = IDE_SECTOR_SIZE;
            if (cmd == 0x20u || cmd == 0x21u || cmd == 0xC4u) {
                g_ide.pio_dir = IDE_DIR_READ;
                g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC | IDE_SR_DRQ);
                raise_irq();
            } else {
                g_ide.pio_dir = IDE_DIR_WRITE;
                g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC | IDE_SR_DRQ);
            }
            return;
        }

        case 0x24u: /* READ SECTORS EXT */
        case 0x29u: /* READ MULTIPLE EXT */
        case 0x34u: /* WRITE SECTORS EXT */
        case 0x39u: { /* WRITE MULTIPLE EXT */
            DWORD count48 = ide_get_sector_count48();
            QWORD lba = ide_compute_lba48();
            if (lba + (QWORD)count48 < lba || lba + (QWORD)count48 > d->total_sectors) {
                cmd_abort(IDE_ER_IDNF);
                return;
            }
            g_ide.transfer_ext = 1u;
            g_ide.xfer_lba = lba;
            g_ide.lba_mode = 1u;
            g_ide.remaining = count48;
            g_ide.chunk = (cmd == 0x29u || cmd == 0x39u)
                ? ((d->multiple > 0u) ? d->multiple : 1u)
                : 1u;
            g_ide.pio_offset = 0u;
            g_ide.pio_length = IDE_SECTOR_SIZE;
            if (cmd == 0x24u || cmd == 0x29u) {
                g_ide.pio_dir = IDE_DIR_READ;
                g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC | IDE_SR_DRQ);
                raise_irq();
            } else {
                g_ide.pio_dir = IDE_DIR_WRITE;
                g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC | IDE_SR_DRQ);
            }
            return;
        }

        case 0x40u: /* READ VERIFY SECTORS */
        case 0x41u: /* READ VERIFY SECTORS (no retry) */
        case 0x42u: { /* READ VERIFY SECTORS EXT */
            BYTE is_lba = 1u;
            DWORD cnt = (cmd == 0x42u) ? ide_get_sector_count48() : count28;
            QWORD lba = (cmd == 0x42u) ? ide_compute_lba48() : resolve_address28(d, &is_lba);
            if (lba == 0xFFFFFFFFFFFFFFFFULL || lba + (QWORD)cnt < lba || lba + (QWORD)cnt > d->total_sectors) {
                cmd_abort(IDE_ER_IDNF);
                return;
            }
            g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC);
            raise_irq();
            return;
        }

        case 0xF8u: /* READ NATIVE MAX ADDRESS */
        case 0x27u: { /* READ NATIVE MAX ADDRESS EXT */
            QWORD max_lba = (d->total_sectors > 0ULL) ? (d->total_sectors - 1ULL) : 0ULL;
            if (cmd == 0x27u) {
                regs_from_lba(max_lba, 1u, 1u);
            } else {
                if (max_lba > (QWORD)IDE_MAX_LBA28) {
                    max_lba = (QWORD)IDE_MAX_LBA28;
                }
                regs_from_lba(max_lba, 1u, 0u);
            }
            g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC);
            raise_irq();
            return;
        }

        case 0xC6u: { /* SET MULTIPLE MODE */
            DWORD n = (DWORD)g_ide.sector_count;
            if (n == 0u) {
                d->multiple = 1u;
            } else if (n > d->max_multiple || (n & (n - 1u)) != 0u) {
                cmd_abort(IDE_ER_ABRT);
                return;
            } else {
                d->multiple = n;
            }
            g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC);
            raise_irq();
            return;
        }

        case 0x91u: { /* INITIALIZE DEVICE PARAMETERS */
            DWORD heads = (DWORD)(g_ide.drive_head & IDE_DH_HEAD_MASK) + 1u;
            DWORD spt = (DWORD)g_ide.sector_count;
            DWORD cyls;
            if (spt == 0u) {
                cmd_abort(IDE_ER_ABRT);
                return;
            }
            d->cur_heads = heads;
            d->cur_spt = spt;
            cyls = (DWORD)(d->total_sectors / ((QWORD)heads * (QWORD)spt));
            if (cyls < 1u) {
                cyls = 1u;
            }
            if (cyls > 16383u) {
                cyls = 16383u;
            }
            d->cur_cylinders = cyls;
            g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC);
            raise_irq();
            return;
        }

        case 0xEFu: /* SET FEATURES */
            if (g_ide.features == 0x03u) {
                BYTE mode = g_ide.sector_count;
                BYTE kind = (BYTE)(mode & 0xF8u);
                BYTE n = (BYTE)(mode & 0x07u);
                if (kind == 0x20u && n <= 2u) {
                    d->mwdma_mode = (INT32)n;
                    d->udma_mode = -1;
                } else if (kind == 0x40u && n <= 5u) {
                    d->udma_mode = (INT32)n;
                    d->mwdma_mode = -1;
                } else if (!(mode <= 0x01u || (kind == 0x08u && n <= 4u))) {
                    cmd_abort(IDE_ER_ABRT);
                    return;
                }
            }
            g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC);
            raise_irq();
            return;

        case 0xE5u: /* CHECK POWER MODE */
            g_ide.sector_count = 0xFFu;
            g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC);
            raise_irq();
            return;

        case 0xE7u: /* FLUSH CACHE */
        case 0xEAu: /* FLUSH CACHE EXT */
        case 0x70u: /* SEEK */
        case 0xE0u: /* STANDBY IMMEDIATE */
        case 0xE1u: /* IDLE IMMEDIATE */
            g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC);
            raise_irq();
            return;

        default:
            if ((cmd & 0xF0u) == 0x10u) {
                /* RECALIBRATE 0x10..0x1F */
                g_ide.lba_mid = 0u;
                g_ide.lba_high = 0u;
                g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC);
                raise_irq();
                return;
            }
            cmd_abort(IDE_ER_ABRT);
            return;
    }
}

INTERNAL void finish_pio_sector(BYTE is_write) {
    if (g_ide.remaining > 0u) {
        g_ide.xfer_lba += 1ULL;
        g_ide.remaining -= 1u;
        g_ide.sector_count = (BYTE)(g_ide.remaining & 0xFFu);
        if (g_ide.transfer_ext) {
            g_ide.hob_sector_count = (BYTE)((g_ide.remaining >> 8) & 0xFFu);
        }
        regs_from_lba(g_ide.xfer_lba, g_ide.lba_mode, g_ide.transfer_ext);
        if (g_ide.remaining > 0u) {
            g_ide.pio_offset = 0u;
            g_ide.pio_length = IDE_SECTOR_SIZE;
            g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC | IDE_SR_DRQ);
            raise_irq();
            return;
        }
    }
    g_ide.pio_dir = IDE_DIR_NONE;
    g_ide.pio_offset = 0u;
    g_ide.pio_length = 0u;
    g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC);
    if (is_write) {
        raise_irq();
    }
}

INTERNAL BYTE pio_read_byte(void) {
    BYTE b;
    if (g_ide.pio_dir != IDE_DIR_READ || g_ide.pio_offset >= g_ide.pio_length) {
        return 0xFFu;
    }
    b = g_ide.pio_buf[g_ide.pio_offset++];
    if (g_ide.pio_offset >= g_ide.pio_length) {
        finish_pio_sector(0u);
    }
    return b;
}

INTERNAL void pio_write_byte(BYTE v) {
    if (g_ide.pio_dir != IDE_DIR_WRITE || g_ide.pio_offset >= g_ide.pio_length) {
        return;
    }
    g_ide.pio_buf[g_ide.pio_offset++] = v;
    if (g_ide.pio_offset >= g_ide.pio_length) {
        finish_pio_sector(1u);
    }
}

/* ---- Exported buffer and module metadata ---- */

WASM_EXPORT DWORD ide_get_version(void) {
    return IDE_MODULE_VERSION;
}

WASM_EXPORT BYTE *ide_get_scratch_ptr(void) {
    return g_ide_scratch;
}

WASM_EXPORT BYTE *ide_get_out_ptr(void) {
    return g_ide_out;
}

WASM_EXPORT DWORD ide_get_buf_size(void) {
    return IDE_SCRATCH_SIZE;
}

/* ---- Exported drive configuration and reset ---- */

WASM_EXPORT void ide_soft_reset(void) {
    g_ide.transfer_ext = 0u;
    g_ide.hob_features = 0u;
    g_ide.hob_sector_count = 0u;
    g_ide.hob_lba_low = 0u;
    g_ide.hob_lba_mid = 0u;
    g_ide.hob_lba_high = 0u;
    g_ide.pio_dir = IDE_DIR_NONE;
    g_ide.pio_offset = 0u;
    g_ide.pio_length = 0u;
    g_ide.remaining = 0u;
    g_ide.chunk = 1u;
    g_ide.error = 0x01u;
    g_ide.sector_count = 0x01u;
    g_ide.lba_low = 0x01u;
    g_ide.lba_mid = 0x00u;
    g_ide.lba_high = 0x00u;
    g_ide.drive_head = 0xA0u;
    g_ide.irq_pending = 0u;
    g_ide.status = has_selected_drive() ? (BYTE)(IDE_SR_DRDY | IDE_SR_DSC) : 0u;
}

WASM_EXPORT void ide_reset(void) {
    mem_zero(&g_ide, sizeof(g_ide));
    ide_soft_reset();
}

WASM_EXPORT INT32 ide_drive_attach(DWORD slot, QWORD total_sectors, DWORD read_only) {
    IdeDrive *d;
    DWORD c = 1u, h = 1u, s = 1u;
    static const BYTE def_serial[] = "VIBEOS0000000001";
    static const BYTE def_fw[]     = "1.0.0";
    static const BYTE def_model[]  = "vibeOS Virtual ATA Disk";

    if (slot >= IDE_MAX_DRIVES) {
        return IDE_ERR_BAD_SLOT;
    }
    d = &g_ide.drives[slot];
    mem_zero(d, sizeof(*d));
    d->present = 1u;
    d->read_only = read_only ? 1u : 0u;
    d->total_sectors = total_sectors;
    calc_chs_geometry(total_sectors, &c, &h, &s);
    d->cylinders = c;
    d->heads = h;
    d->spt = s;
    d->cur_cylinders = c;
    d->cur_heads = h;
    d->cur_spt = s;
    d->multiple = 16u;
    d->max_multiple = 16u;
    d->mwdma_mode = -1;
    d->udma_mode = -1;
    copy_ascii_padded(d->serial, IDE_MAX_SERIAL_LEN, def_serial, sizeof(def_serial) - 1u);
    copy_ascii_padded(d->firmware, IDE_MAX_FW_LEN, def_fw, sizeof(def_fw) - 1u);
    copy_ascii_padded(d->model, IDE_MAX_MODEL_LEN, def_model, sizeof(def_model) - 1u);

    if (slot == selected_slot()) {
        g_ide.status = (BYTE)(IDE_SR_DRDY | IDE_SR_DSC);
    }
    return IDE_OK;
}

WASM_EXPORT INT32 ide_drive_detach(DWORD slot) {
    if (slot >= IDE_MAX_DRIVES) {
        return IDE_ERR_BAD_SLOT;
    }
    mem_zero(&g_ide.drives[slot], sizeof(g_ide.drives[slot]));
    if (slot == selected_slot()) {
        g_ide.status = 0u;
    }
    return IDE_OK;
}

WASM_EXPORT INT32 ide_drive_set_strings(
    DWORD slot,
    const BYTE *serial,
    DWORD serial_len,
    const BYTE *firmware,
    DWORD fw_len,
    const BYTE *model,
    DWORD model_len
) {
    IdeDrive *d;
    if (slot >= IDE_MAX_DRIVES) {
        return IDE_ERR_BAD_SLOT;
    }
    d = &g_ide.drives[slot];
    if (!d->present) {
        return IDE_ERR_NO_DRIVE;
    }
    if (serial != NULL) {
        copy_ascii_padded(d->serial, IDE_MAX_SERIAL_LEN, serial, serial_len);
    }
    if (firmware != NULL) {
        copy_ascii_padded(d->firmware, IDE_MAX_FW_LEN, firmware, fw_len);
    }
    if (model != NULL) {
        copy_ascii_padded(d->model, IDE_MAX_MODEL_LEN, model, model_len);
    }
    return IDE_OK;
}

WASM_EXPORT INT32 ide_drive_set_geometry(DWORD slot, DWORD cyls, DWORD heads, DWORD spt) {
    IdeDrive *d;
    if (slot >= IDE_MAX_DRIVES) {
        return IDE_ERR_BAD_SLOT;
    }
    if (cyls == 0u || heads == 0u || spt == 0u) {
        return IDE_ERR_BAD_PARAM;
    }
    d = &g_ide.drives[slot];
    if (!d->present) {
        return IDE_ERR_NO_DRIVE;
    }
    d->cylinders = cyls;
    d->heads = heads;
    d->spt = spt;
    d->cur_cylinders = cyls;
    d->cur_heads = heads;
    d->cur_spt = spt;
    return IDE_OK;
}

WASM_EXPORT INT32 ide_chs_geometry(QWORD total_sectors, BYTE *out_chs12) {
    DWORD c = 1u, h = 1u, s = 1u;
    if (out_chs12 == NULL) {
        return IDE_ERR_NULL;
    }
    calc_chs_geometry(total_sectors, &c, &h, &s);
    write_le32(out_chs12 + 0u, c);
    write_le32(out_chs12 + 4u, h);
    write_le32(out_chs12 + 8u, s);
    return 12;
}

WASM_EXPORT DWORD ide_drive_is_present(DWORD slot) {
    return (slot < IDE_MAX_DRIVES) ? (DWORD)g_ide.drives[slot].present : 0u;
}

WASM_EXPORT QWORD ide_drive_get_total_sectors(DWORD slot) {
    return (slot < IDE_MAX_DRIVES) ? g_ide.drives[slot].total_sectors : 0ULL;
}

WASM_EXPORT DWORD ide_drive_get_multiple(DWORD slot) {
    return (slot < IDE_MAX_DRIVES) ? g_ide.drives[slot].multiple : 0u;
}

WASM_EXPORT INT32 ide_drive_get_mwdma_mode(DWORD slot) {
    return (slot < IDE_MAX_DRIVES) ? g_ide.drives[slot].mwdma_mode : -1;
}

WASM_EXPORT INT32 ide_drive_get_udma_mode(DWORD slot) {
    return (slot < IDE_MAX_DRIVES) ? g_ide.drives[slot].udma_mode : -1;
}

/* ---- Exported taskfile port I/O (0x1F0..0x1F7, 0x3F6, 0x3F7) ---- */

WASM_EXPORT BYTE ide_port_read8(DWORD port) {
    BYTE hob;
    if (port == IDE_PRIMARY_CTRL) {
        /* Alternate status does NOT clear pending IRQ */
        return has_selected_drive() ? g_ide.status : 0u;
    }
    if (port == IDE_PRIMARY_ADDR) {
        BYTE ds = (selected_slot() == 0u) ? 0x01u : 0x02u;
        BYTE head_inv = (BYTE)((~(g_ide.drive_head & IDE_DH_HEAD_MASK)) & IDE_DH_HEAD_MASK);
        return (BYTE)(0x80u | (head_inv << 2) | ds);
    }
    if (port < IDE_PRIMARY_BASE || port > (IDE_PRIMARY_BASE + 7u)) {
        return 0xFFu;
    }
    hob = ((g_ide.control & IDE_CTL_HOB) != 0u) ? 1u : 0u;
    switch (port - IDE_PRIMARY_BASE) {
        case 0u: return pio_read_byte();
        case 1u: return hob ? g_ide.hob_features : g_ide.error;
        case 2u: return hob ? g_ide.hob_sector_count : g_ide.sector_count;
        case 3u: return hob ? g_ide.hob_lba_low : g_ide.lba_low;
        case 4u: return hob ? g_ide.hob_lba_mid : g_ide.lba_mid;
        case 5u: return hob ? g_ide.hob_lba_high : g_ide.lba_high;
        case 6u: return g_ide.drive_head;
        case 7u:
            /* Reading regular status clears pending IRQ */
            g_ide.irq_pending = 0u;
            return has_selected_drive() ? g_ide.status : 0u;
        default:
            return 0xFFu;
    }
}

WASM_EXPORT WORD ide_port_read16(DWORD port) {
    if (port == IDE_PRIMARY_BASE) {
        BYTE lo = pio_read_byte();
        BYTE hi = pio_read_byte();
        return (WORD)((WORD)lo | ((WORD)hi << 8));
    }
    return (WORD)ide_port_read8(port);
}

WASM_EXPORT DWORD ide_port_read32(DWORD port) {
    if (port == IDE_PRIMARY_BASE) {
        DWORD b0 = (DWORD)pio_read_byte();
        DWORD b1 = (DWORD)pio_read_byte();
        DWORD b2 = (DWORD)pio_read_byte();
        DWORD b3 = (DWORD)pio_read_byte();
        return b0 | (b1 << 8) | (b2 << 16) | (b3 << 24);
    }
    return (DWORD)ide_port_read8(port);
}

WASM_EXPORT void ide_port_write8(DWORD port, BYTE val) {
    if (port == IDE_PRIMARY_CTRL) {
        BYTE prev_srst = (BYTE)(g_ide.control & IDE_CTL_SRST);
        BYTE next_srst = (BYTE)(val & IDE_CTL_SRST);
        g_ide.control = val;
        if (next_srst != 0u && prev_srst == 0u) {
            ide_soft_reset();
        }
        return;
    }
    if (port < IDE_PRIMARY_BASE || port > (IDE_PRIMARY_BASE + 7u)) {
        return;
    }
    switch (port - IDE_PRIMARY_BASE) {
        case 0u:
            pio_write_byte(val);
            return;
        case 1u:
            g_ide.control &= (BYTE)(~IDE_CTL_HOB);
            g_ide.hob_features = g_ide.features;
            g_ide.features = val;
            return;
        case 2u:
            g_ide.control &= (BYTE)(~IDE_CTL_HOB);
            g_ide.hob_sector_count = g_ide.sector_count;
            g_ide.sector_count = val;
            return;
        case 3u:
            g_ide.control &= (BYTE)(~IDE_CTL_HOB);
            g_ide.hob_lba_low = g_ide.lba_low;
            g_ide.lba_low = val;
            return;
        case 4u:
            g_ide.control &= (BYTE)(~IDE_CTL_HOB);
            g_ide.hob_lba_mid = g_ide.lba_mid;
            g_ide.lba_mid = val;
            return;
        case 5u:
            g_ide.control &= (BYTE)(~IDE_CTL_HOB);
            g_ide.hob_lba_high = g_ide.lba_high;
            g_ide.lba_high = val;
            return;
        case 6u:
            g_ide.control &= (BYTE)(~IDE_CTL_HOB);
            g_ide.drive_head = val;
            g_ide.status = has_selected_drive() ? (BYTE)(IDE_SR_DRDY | IDE_SR_DSC) : 0u;
            return;
        case 7u:
            g_ide.control &= (BYTE)(~IDE_CTL_HOB);
            execute_command(val);
            return;
        default:
            return;
    }
}

WASM_EXPORT void ide_port_write16(DWORD port, DWORD val) {
    if (port == IDE_PRIMARY_BASE) {
        pio_write_byte((BYTE)(val & 0xFFu));
        pio_write_byte((BYTE)((val >> 8) & 0xFFu));
        return;
    }
    ide_port_write8(port, (BYTE)(val & 0xFFu));
}

WASM_EXPORT void ide_port_write32(DWORD port, DWORD val) {
    if (port == IDE_PRIMARY_BASE) {
        pio_write_byte((BYTE)(val & 0xFFu));
        pio_write_byte((BYTE)((val >> 8) & 0xFFu));
        pio_write_byte((BYTE)((val >> 16) & 0xFFu));
        pio_write_byte((BYTE)((val >> 24) & 0xFFu));
        return;
    }
    ide_port_write8(port, (BYTE)(val & 0xFFu));
}

/* ---- Exported state inspection & PIO buffer accessors ---- */

WASM_EXPORT BYTE ide_get_status(void) { return g_ide.status; }
WASM_EXPORT BYTE ide_get_error(void) { return g_ide.error; }
WASM_EXPORT BYTE ide_get_control(void) { return g_ide.control; }
WASM_EXPORT BYTE ide_get_irq_pending(void) { return g_ide.irq_pending; }
WASM_EXPORT DWORD ide_get_irq_count(void) { return g_ide.irq_count; }
WASM_EXPORT DWORD ide_get_selected_drive(void) { return selected_slot(); }
WASM_EXPORT BYTE ide_get_pio_dir(void) { return g_ide.pio_dir; }
WASM_EXPORT DWORD ide_get_pio_offset(void) { return g_ide.pio_offset; }
WASM_EXPORT DWORD ide_get_pio_length(void) { return g_ide.pio_length; }
WASM_EXPORT DWORD ide_get_pio_remaining(void) { return g_ide.remaining; }
WASM_EXPORT QWORD ide_get_xfer_lba(void) { return g_ide.xfer_lba; }
WASM_EXPORT BYTE ide_get_transfer_ext(void) { return g_ide.transfer_ext; }
WASM_EXPORT BYTE ide_get_last_cmd(void) { return g_ide.last_cmd; }

WASM_EXPORT BYTE ide_get_reg(DWORD reg_idx, DWORD hob) {
    if (hob != 0u) {
        switch (reg_idx) {
            case 1u: return g_ide.hob_features;
            case 2u: return g_ide.hob_sector_count;
            case 3u: return g_ide.hob_lba_low;
            case 4u: return g_ide.hob_lba_mid;
            case 5u: return g_ide.hob_lba_high;
            default: return 0u;
        }
    }
    switch (reg_idx) {
        case 1u: return g_ide.error;
        case 2u: return g_ide.sector_count;
        case 3u: return g_ide.lba_low;
        case 4u: return g_ide.lba_mid;
        case 5u: return g_ide.lba_high;
        case 6u: return g_ide.drive_head;
        case 7u: return g_ide.status;
        default: return 0u;
    }
}

WASM_EXPORT INT32 ide_pio_set_data(const BYTE *src, DWORD len) {
    DWORD n = len;
    if (src == NULL) {
        return IDE_ERR_NULL;
    }
    if (n > IDE_SECTOR_SIZE) {
        n = IDE_SECTOR_SIZE;
    }
    mem_copy(g_ide.pio_buf, src, n);
    if (n < IDE_SECTOR_SIZE) {
        mem_zero(g_ide.pio_buf + n, IDE_SECTOR_SIZE - n);
    }
    return (INT32)n;
}

WASM_EXPORT INT32 ide_pio_get_data(BYTE *dst, DWORD max_len) {
    DWORD n = max_len;
    if (dst == NULL) {
        return IDE_ERR_NULL;
    }
    if (n > IDE_SECTOR_SIZE) {
        n = IDE_SECTOR_SIZE;
    }
    mem_copy(dst, g_ide.pio_buf, n);
    return (INT32)n;
}

/* ---- Exported ATA command table & flag formatters ---- */

WASM_EXPORT DWORD ide_cmd_count(void) {
    return IDE_CMD_TABLE_LEN;
}

WASM_EXPORT const char *ide_cmd_name_ptr(BYTE opcode) {
    const IdeCmdEntry *e = find_cmd_entry(opcode);
    return (e != NULL) ? e->name : "UNKNOWN";
}

WASM_EXPORT INT32 ide_cmd_name(BYTE opcode, BYTE *out, DWORD cap) {
    const char *name = ide_cmd_name_ptr(opcode);
    if (out == NULL || cap == 0u) {
        return IDE_ERR_NULL;
    }
    return (INT32)cstr_copy(out, cap, name);
}

WASM_EXPORT DWORD ide_cmd_is_48bit(BYTE opcode) {
    const IdeCmdEntry *e = find_cmd_entry(opcode);
    return (e != NULL && (e->flags & IDE_CMD_FLAG_48BIT) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD ide_cmd_is_dma(BYTE opcode) {
    const IdeCmdEntry *e = find_cmd_entry(opcode);
    return (e != NULL && (e->flags & IDE_CMD_FLAG_DMA) != 0u) ? 1u : 0u;
}

WASM_EXPORT DWORD ide_cmd_is_pio_data(BYTE opcode) {
    const IdeCmdEntry *e = find_cmd_entry(opcode);
    return (e != NULL && (e->flags & IDE_CMD_FLAG_PIO) != 0u) ? 1u : 0u;
}

INTERNAL DWORD append_flag(BYTE *out, DWORD pos, DWORD cap, const char *flag) {
    DWORD flen = cstr_len(flag);
    DWORD i;
    if (pos > 0u) {
        if (pos + 1u >= cap) {
            return pos;
        }
        out[pos++] = (BYTE)'|';
    }
    if (pos + flen >= cap) {
        return pos;
    }
    for (i = 0u; i < flen; i++) {
        out[pos++] = (BYTE)flag[i];
    }
    out[pos] = 0u;
    return pos;
}

WASM_EXPORT INT32 ide_status_flags_str(BYTE status, BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    if (out == NULL || cap == 0u) {
        return IDE_ERR_NULL;
    }
    out[0] = 0u;
    if ((status & IDE_SR_BSY)  != 0u) { pos = append_flag(out, pos, cap, "BSY"); }
    if ((status & IDE_SR_DRDY) != 0u) { pos = append_flag(out, pos, cap, "DRDY"); }
    if ((status & IDE_SR_DF)   != 0u) { pos = append_flag(out, pos, cap, "DF"); }
    if ((status & IDE_SR_DSC)  != 0u) { pos = append_flag(out, pos, cap, "DSC"); }
    if ((status & IDE_SR_DRQ)  != 0u) { pos = append_flag(out, pos, cap, "DRQ"); }
    if ((status & IDE_SR_CORR) != 0u) { pos = append_flag(out, pos, cap, "CORR"); }
    if ((status & IDE_SR_IDX)  != 0u) { pos = append_flag(out, pos, cap, "IDX"); }
    if ((status & IDE_SR_ERR)  != 0u) { pos = append_flag(out, pos, cap, "ERR"); }
    if (pos == 0u) {
        pos = cstr_copy(out, cap, "NONE");
    }
    return (INT32)pos;
}

WASM_EXPORT INT32 ide_error_flags_str(BYTE err, BYTE *out, DWORD cap) {
    DWORD pos = 0u;
    if (out == NULL || cap == 0u) {
        return IDE_ERR_NULL;
    }
    out[0] = 0u;
    if ((err & IDE_ER_BBK)   != 0u) { pos = append_flag(out, pos, cap, "BBK"); }
    if ((err & IDE_ER_UNC)   != 0u) { pos = append_flag(out, pos, cap, "UNC"); }
    if ((err & IDE_ER_MC)    != 0u) { pos = append_flag(out, pos, cap, "MC"); }
    if ((err & IDE_ER_IDNF)  != 0u) { pos = append_flag(out, pos, cap, "IDNF"); }
    if ((err & IDE_ER_MCR)   != 0u) { pos = append_flag(out, pos, cap, "MCR"); }
    if ((err & IDE_ER_ABRT)  != 0u) { pos = append_flag(out, pos, cap, "ABRT"); }
    if ((err & IDE_ER_TK0NF) != 0u) { pos = append_flag(out, pos, cap, "TK0NF"); }
    if ((err & IDE_ER_AMNF)  != 0u) { pos = append_flag(out, pos, cap, "AMNF"); }
    if (pos == 0u) {
        pos = cstr_copy(out, cap, "NONE");
    }
    return (INT32)pos;
}
