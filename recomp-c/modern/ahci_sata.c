/*
 * Standalone freestanding wasm32 Intel AHCI 1.3.1 / SATA 3.5 codec.
 *
 * Specifications & origins:
 *   - Serial ATA Advanced Host Controller Interface (AHCI) 1.3.1:
 *       Section 3.1   Generic Host Control Registers (CAP, GHC)
 *       Section 3.3   Port Registers (PxCMD, PxTFD, PxSSTS)
 *       Section 4.2.2 Command Header (32 bytes, DW0..DW7)
 *       Section 4.2.3 Command Table & PRDT Entry (16 bytes, DW0..DW3)
 *   - Serial ATA Revision 3.5 Specification:
 *       Section 10.3  Frame Information Structures (FIS)
 *         0x27 Register - Host to Device (20 bytes)
 *         0x34 Register - Device to Host (20 bytes)
 *         0x41 DMA Setup - Bidirectional (28 bytes)
 *         0x5F PIO Setup - Device to Host (20 bytes)
 *         0xA1 Set Device Bits - Device to Host (8 bytes)
 *   - ATA/ATAPI Command Set (ACS-3 / ACS-4):
 *       Standard ATA command opcode name table and attributes.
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

#define AHCI_MODULE_VERSION             0x00010301u /* AHCI 1.3.1 */
#define AHCI_SCRATCH_SIZE               4096u
#define AHCI_OUT_SIZE                   4096u

static BYTE g_ahci_scratch[AHCI_SCRATCH_SIZE];
static BYTE g_ahci_out[AHCI_OUT_SIZE];

/* ---- Status / error codes ---- */

#define AHCI_OK                         0
#define AHCI_ERR_NULL                   (-1)
#define AHCI_ERR_SIZE                   (-2)
#define AHCI_ERR_BAD_FIS_TYPE           (-3)
#define AHCI_ERR_BAD_PARAM              (-4)
#define AHCI_ERR_ALIGN                  (-5)
#define AHCI_ERR_OVERFLOW               (-6)

/* ---- Structure byte sizes ---- */

#define AHCI_CMD_HDR_SIZE               32u
#define AHCI_CMD_TBL_HDR_SIZE           128u
#define AHCI_PRDT_ENTRY_SIZE            16u
#define AHCI_MAX_CMD_SLOTS              32u
#define AHCI_MAX_PRDT_ENTRIES           65535u
#define AHCI_PRDT_MAX_DBC_RAW           0x003FFFFFu /* 22-bit: 4 MiB - 1 */
#define AHCI_PRDT_MAX_BYTES             0x00400000u /* 4 MiB */

/* ---- SATA 3.5 FIS type codes ---- */

#define SATA_FIS_TYPE_REG_H2D           0x27u
#define SATA_FIS_TYPE_REG_D2H           0x34u
#define SATA_FIS_TYPE_DMA_ACT           0x39u
#define SATA_FIS_TYPE_DMA_SETUP         0x41u
#define SATA_FIS_TYPE_DATA              0x46u
#define SATA_FIS_TYPE_BIST              0x58u
#define SATA_FIS_TYPE_PIO_SETUP         0x5Fu
#define SATA_FIS_TYPE_DEV_BITS          0xA1u

/* Fixed FIS wire sizes in bytes */
#define SATA_FIS_LEN_REG_H2D            20u
#define SATA_FIS_LEN_REG_D2H            20u
#define SATA_FIS_LEN_DMA_ACT            4u
#define SATA_FIS_LEN_DMA_SETUP          28u
#define SATA_FIS_LEN_BIST               12u
#define SATA_FIS_LEN_PIO_SETUP          20u
#define SATA_FIS_LEN_DEV_BITS           8u

/* ---- HBA CAP register bit masks (AHCI 1.3.1 Section 3.1.1) ---- */

#define AHCI_CAP_NP_MASK                0x0000001Fu
#define AHCI_CAP_SXS                    (1u << 5)
#define AHCI_CAP_EMS                    (1u << 6)
#define AHCI_CAP_CCCS                   (1u << 7)
#define AHCI_CAP_NCS_SHIFT              8u
#define AHCI_CAP_NCS_MASK               0x00001F00u
#define AHCI_CAP_PSC                    (1u << 13)
#define AHCI_CAP_SSC                    (1u << 14)
#define AHCI_CAP_PMD                    (1u << 15)
#define AHCI_CAP_FBSS                   (1u << 16)
#define AHCI_CAP_SPM                    (1u << 17)
#define AHCI_CAP_SAM                    (1u << 18)
#define AHCI_CAP_ISS_SHIFT              20u
#define AHCI_CAP_ISS_MASK               0x00F00000u
#define AHCI_CAP_SCLO                   (1u << 24)
#define AHCI_CAP_SAL                    (1u << 25)
#define AHCI_CAP_SALP                   (1u << 26)
#define AHCI_CAP_SSS                    (1u << 27)
#define AHCI_CAP_SMPS                   (1u << 28)
#define AHCI_CAP_SSNTF                  (1u << 29)
#define AHCI_CAP_SNCQ                   (1u << 30)
#define AHCI_CAP_S64A                   (1u << 31)

/* ---- HBA GHC register bit masks (AHCI 1.3.1 Section 3.1.2) ---- */

#define AHCI_GHC_HR                     (1u << 0)
#define AHCI_GHC_IE                     (1u << 1)
#define AHCI_GHC_MRSM                   (1u << 2)
#define AHCI_GHC_AE                     (1u << 31)

/* ---- Port PxCMD register bit masks (AHCI 1.3.1 Section 3.3.7) ---- */

#define AHCI_PXCMD_ST                   (1u << 0)
#define AHCI_PXCMD_SUD                  (1u << 1)
#define AHCI_PXCMD_POD                  (1u << 2)
#define AHCI_PXCMD_CLO                  (1u << 3)
#define AHCI_PXCMD_FRE                  (1u << 4)
#define AHCI_PXCMD_CCS_SHIFT            8u
#define AHCI_PXCMD_CCS_MASK             0x00001F00u
#define AHCI_PXCMD_MPSS                 (1u << 13)
#define AHCI_PXCMD_FR                   (1u << 14)
#define AHCI_PXCMD_CR                   (1u << 15)
#define AHCI_PXCMD_CPS                  (1u << 16)
#define AHCI_PXCMD_PMA                  (1u << 17)
#define AHCI_PXCMD_HPCP                 (1u << 18)
#define AHCI_PXCMD_MPSP                 (1u << 19)
#define AHCI_PXCMD_CPD                  (1u << 20)
#define AHCI_PXCMD_ESP                  (1u << 21)
#define AHCI_PXCMD_FBSCP                (1u << 22)
#define AHCI_PXCMD_APSTE                (1u << 23)
#define AHCI_PXCMD_ATAPI                (1u << 24)
#define AHCI_PXCMD_DLAE                 (1u << 25)
#define AHCI_PXCMD_ALPE                 (1u << 26)
#define AHCI_PXCMD_ASP                  (1u << 27)
#define AHCI_PXCMD_ICC_SHIFT            28u
#define AHCI_PXCMD_ICC_MASK             0xF0000000u

/* ---- Port PxTFD register bit masks (AHCI 1.3.1 Section 3.3.8) ---- */

#define AHCI_PXTFD_STS_MASK             0x000000FFu
#define AHCI_PXTFD_ERR_SHIFT            8u
#define AHCI_PXTFD_ERR_MASK             0x0000FF00u
#define AHCI_ATA_STS_ERR                (1u << 0)
#define AHCI_ATA_STS_DRQ                (1u << 3)
#define AHCI_ATA_STS_DF                 (1u << 5)
#define AHCI_ATA_STS_DRDY               (1u << 6)
#define AHCI_ATA_STS_BSY                (1u << 7)

/* ---- Port PxSSTS register bit masks (AHCI 1.3.1 Section 3.3.10) ---- */

#define AHCI_PXSSTS_DET_MASK            0x0000000Fu
#define AHCI_PXSSTS_SPD_SHIFT           4u
#define AHCI_PXSSTS_SPD_MASK            0x000000F0u
#define AHCI_PXSSTS_IPM_SHIFT           8u
#define AHCI_PXSSTS_IPM_MASK            0x00000F00u

/* ---- Command Header DW0 bit masks (AHCI 1.3.1 Section 4.2.2) ---- */

#define AHCI_CMDHDR_CFL_MASK            0x0000001Fu
#define AHCI_CMDHDR_ATAPI               (1u << 5)
#define AHCI_CMDHDR_WRITE               (1u << 6)
#define AHCI_CMDHDR_PREFETCH            (1u << 7)
#define AHCI_CMDHDR_RESET               (1u << 8)
#define AHCI_CMDHDR_BIST                (1u << 9)
#define AHCI_CMDHDR_CLEAR_BUSY          (1u << 10)
#define AHCI_CMDHDR_PMP_SHIFT           12u
#define AHCI_CMDHDR_PMP_MASK            0x0000F000u
#define AHCI_CMDHDR_PRDTL_SHIFT         16u

/* ---- ATA Command Opcodes (ACS-3 / ACS-4) ---- */

#define ATA_CMD_NOP                     0x00u
#define ATA_CMD_DATA_SET_MGMT           0x06u
#define ATA_CMD_DEVICE_RESET            0x08u
#define ATA_CMD_READ_SECTORS            0x20u
#define ATA_CMD_READ_SECTORS_EXT        0x24u
#define ATA_CMD_READ_DMA_EXT            0x25u
#define ATA_CMD_READ_NATIVE_MAX_EXT     0x27u
#define ATA_CMD_READ_MULTIPLE_EXT       0x29u
#define ATA_CMD_READ_LOG_EXT            0x2Fu
#define ATA_CMD_WRITE_SECTORS           0x30u
#define ATA_CMD_WRITE_SECTORS_EXT       0x34u
#define ATA_CMD_WRITE_DMA_EXT           0x35u
#define ATA_CMD_SET_MAX_ADDR_EXT        0x37u
#define ATA_CMD_WRITE_MULTIPLE_EXT      0x39u
#define ATA_CMD_WRITE_LOG_EXT           0x3Fu
#define ATA_CMD_READ_VERIFY             0x40u
#define ATA_CMD_READ_VERIFY_EXT         0x42u
#define ATA_CMD_READ_LOG_DMA_EXT        0x47u
#define ATA_CMD_WRITE_LOG_DMA_EXT       0x57u
#define ATA_CMD_READ_FPDMA_QUEUED       0x60u
#define ATA_CMD_WRITE_FPDMA_QUEUED      0x61u
#define ATA_CMD_EXEC_DEV_DIAG           0x90u
#define ATA_CMD_PACKET                  0xA0u
#define ATA_CMD_IDENTIFY_PACKET         0xA1u
#define ATA_CMD_SMART                   0xB0u
#define ATA_CMD_READ_MULTIPLE           0xC4u
#define ATA_CMD_WRITE_MULTIPLE          0xC5u
#define ATA_CMD_SET_MULTIPLE_MODE       0xC6u
#define ATA_CMD_READ_DMA                0xC8u
#define ATA_CMD_WRITE_DMA               0xCAu
#define ATA_CMD_STANDBY_IMMEDIATE       0xE0u
#define ATA_CMD_IDLE_IMMEDIATE          0xE1u
#define ATA_CMD_STANDBY                 0xE2u
#define ATA_CMD_IDLE                    0xE3u
#define ATA_CMD_READ_BUFFER             0xE4u
#define ATA_CMD_CHECK_POWER_MODE        0xE5u
#define ATA_CMD_SLEEP                   0xE6u
#define ATA_CMD_FLUSH_CACHE             0xE7u
#define ATA_CMD_WRITE_BUFFER            0xE8u
#define ATA_CMD_FLUSH_CACHE_EXT         0xEAu
#define ATA_CMD_IDENTIFY                0xECu
#define ATA_CMD_SET_FEATURES            0xEFu
#define ATA_CMD_SECURITY_SET_PWD        0xF1u
#define ATA_CMD_SECURITY_UNLOCK         0xF2u
#define ATA_CMD_SECURITY_ERASE_PREP     0xF3u
#define ATA_CMD_SECURITY_ERASE_UNIT     0xF4u
#define ATA_CMD_SECURITY_FREEZE_LOCK    0xF5u
#define ATA_CMD_READ_NATIVE_MAX         0xF8u

/* ---- Internal freestanding helpers (no libc imports) ---- */

INTERNAL void ahci_zero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    while (n > 0u) {
        *p++ = 0u;
        n--;
    }
}

INTERNAL WORD read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL void write_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL DWORD read_le32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void write_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL QWORD read_lba48(const BYTE *fis) {
    QWORD lba = 0u;
    lba |= (QWORD)fis[4];
    lba |= (QWORD)fis[5] << 8;
    lba |= (QWORD)fis[6] << 16;
    lba |= (QWORD)fis[8] << 24;
    lba |= (QWORD)fis[9] << 32;
    lba |= (QWORD)fis[10] << 40;
    return lba;
}

INTERNAL void write_lba48(BYTE *fis, QWORD lba) {
    fis[4]  = (BYTE)(lba & 0xFFu);
    fis[5]  = (BYTE)((lba >> 8) & 0xFFu);
    fis[6]  = (BYTE)((lba >> 16) & 0xFFu);
    fis[8]  = (BYTE)((lba >> 24) & 0xFFu);
    fis[9]  = (BYTE)((lba >> 32) & 0xFFu);
    fis[10] = (BYTE)((lba >> 40) & 0xFFu);
}

INTERNAL size_t ahci_cstr_len(const char *s) {
    size_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

/* ---- Decoded register and structure types (flat, little-endian safe) ---- */

typedef struct {
    DWORD num_ports;       /* 1..32 (NP + 1) */
    DWORD num_cmd_slots;   /* 1..32 (NCS + 1) */
    DWORD iss;             /* 1=Gen1, 2=Gen2, 3=Gen3 */
    DWORD flags;           /* bitmask of boolean CAP bits (raw CAP & 0xFFE0E0E0) */
    BYTE  sxs;
    BYTE  ems;
    BYTE  cccs;
    BYTE  psc;
    BYTE  ssc;
    BYTE  pmd;
    BYTE  fbss;
    BYTE  spm;
    BYTE  sam;
    BYTE  sclo;
    BYTE  sal;
    BYTE  salp;
    BYTE  sss;
    BYTE  smps;
    BYTE  ssntf;
    BYTE  sncq;
    BYTE  s64a;
} AhciCapDecoded;

typedef struct {
    BYTE hr;               /* HBA Reset */
    BYTE ie;               /* Interrupt Enable */
    BYTE mrsm;             /* MSI Revert to Single Message */
    BYTE ae;               /* AHCI Enable */
} AhciGhcDecoded;

typedef struct {
    BYTE st;               /* Start */
    BYTE sud;              /* Spin-Up Device */
    BYTE pod;              /* Power On Device */
    BYTE clo;              /* Command List Override */
    BYTE fre;              /* FIS Receive Enable */
    BYTE ccs;              /* Current Command Slot (0..31) */
    BYTE mpss;             /* Mechanical Presence Switch State */
    BYTE fr;               /* FIS Receive Running */
    BYTE cr;               /* Command List Running */
    BYTE cps;              /* Cold Presence State */
    BYTE pma;              /* Port Multiplier Attached */
    BYTE hpcp;             /* Hot Plug Capable Port */
    BYTE mpsp;             /* Mechanical Presence Switch Attached */
    BYTE cpd;              /* Cold Presence Detection */
    BYTE esp;              /* External SATA Port */
    BYTE fbscp;            /* FIS-based Switching Capable Port */
    BYTE apste;            /* Automatic Partial to Slumber Enabled */
    BYTE atapi;            /* Device is ATAPI */
    BYTE dlae;             /* Drive LED on ATAPI Enable */
    BYTE alpe;             /* Aggressive LPM Enable */
    BYTE asp;              /* Aggressive Slumber / Partial */
    BYTE icc;              /* Interface Communication Control (0..15) */
} AhciPxCmdDecoded;

typedef struct {
    BYTE sts;              /* Raw status byte */
    BYTE err;              /* Raw error byte */
    BYTE bsy;              /* sts bit 7 */
    BYTE drdy;             /* sts bit 6 */
    BYTE df;               /* sts bit 5 */
    BYTE drq;              /* sts bit 3 */
    BYTE err_flag;         /* sts bit 0 */
} AhciPxTfdDecoded;

typedef struct {
    BYTE det;              /* Device Detection (0..15) */
    BYTE spd;              /* Interface Speed (0..15) */
    BYTE ipm;              /* Interface Power Management (0..15) */
    BYTE link_up;          /* 1 if det == 3 && spd != 0 */
} AhciPxSstsDecoded;

typedef struct {
    DWORD prdbc;           /* Physical Region Descriptor Byte Count */
    DWORD ctba_lo;         /* Command Table Base Address low 32 bits */
    DWORD ctba_hi;         /* Command Table Base Address high 32 bits */
    WORD  prdtl;           /* PRDT entry count (0..65535) */
    BYTE  cfl;             /* Command FIS length in DWORDs (2..16) */
    BYTE  atapi;           /* A bit */
    BYTE  write;           /* W bit (1=H2D) */
    BYTE  prefetch;        /* P bit */
    BYTE  reset;           /* R bit */
    BYTE  bist;            /* B bit */
    BYTE  clear_busy;      /* C bit */
    BYTE  pmp;             /* Port Multiplier Port (0..15) */
} AhciCmdHeader;

typedef struct {
    DWORD dba_lo;          /* Data Base Address low 32 bits */
    DWORD dba_hi;          /* Data Base Address high 32 bits */
    DWORD byte_count;      /* Decoded transfer size in bytes (1..4194304) */
    BYTE  ioc;             /* Interrupt on Completion (I bit) */
    BYTE  pad[3];
} AhciPrdtEntry;

typedef struct {
    QWORD lba;             /* 48-bit LBA */
    WORD  features;        /* 16-bit features (low: byte 3, high: byte 11) */
    WORD  count;           /* 16-bit sector count (low: byte 12, high: byte 13) */
    BYTE  pmp;             /* Port Multiplier Port (0..15) */
    BYTE  is_cmd;          /* C bit (1=command, 0=control) */
    BYTE  command;         /* ATA command opcode */
    BYTE  device;          /* Device register */
    BYTE  icc;             /* Isochronous Command Completion */
    BYTE  control;         /* Control register */
    BYTE  pad[2];
} SataFisRegH2D;

typedef struct {
    QWORD lba;             /* 48-bit LBA */
    WORD  count;           /* 16-bit sector count */
    BYTE  pmp;             /* Port Multiplier Port (0..15) */
    BYTE  irq;             /* I bit */
    BYTE  status;          /* ATA Status */
    BYTE  error;           /* ATA Error */
    BYTE  device;          /* Device register */
    BYTE  pad[1];
} SataFisRegD2H;

typedef struct {
    QWORD lba;             /* 48-bit LBA */
    WORD  count;           /* 16-bit sector count */
    WORD  transfer_count;  /* 16-bit PIO transfer byte count */
    BYTE  pmp;             /* Port Multiplier Port (0..15) */
    BYTE  irq;             /* I bit */
    BYTE  dir_d2h;         /* D bit (1=D2H, 0=H2D) */
    BYTE  status;          /* Initial ATA Status */
    BYTE  error;           /* ATA Error */
    BYTE  device;          /* Device register */
    BYTE  e_status;        /* Ending ATA Status */
    BYTE  pad[1];
} SataFisPioSetup;

typedef struct {
    DWORD dma_buf_id_lo;   /* DMA Buffer Identifier low 32 bits */
    DWORD dma_buf_id_hi;   /* DMA Buffer Identifier high 32 bits */
    DWORD dma_buf_offset;  /* Byte offset into buffer (low 2 bits must be 0) */
    DWORD dma_xfer_count;  /* Transfer byte count (bit 0 must be 0) */
    BYTE  pmp;             /* Port Multiplier Port (0..15) */
    BYTE  irq;             /* I bit */
    BYTE  dir_d2h;         /* D bit (1=D2H, 0=H2D) */
    BYTE  auto_activate;   /* A bit */
} SataFisDmaSetup;

typedef struct {
    DWORD sactive;         /* Protocol specific / SActive (NCQ tags) */
    BYTE  pmp;             /* Port Multiplier Port (0..15) */
    BYTE  irq;             /* I bit */
    BYTE  notification;    /* N bit */
    BYTE  status_lo;       /* Status bits [2:0] */
    BYTE  status_hi;       /* Status bits [6:4] */
    BYTE  error;           /* ATA Error */
    BYTE  pad[2];
} SataFisDevBits;

/* ---- Static instance helpers / ABI exports ---- */

WASM_EXPORT DWORD ahci_module_version(void) {
    return AHCI_MODULE_VERSION;
}

WASM_EXPORT BYTE *ahci_get_scratch_ptr(void) {
    return g_ahci_scratch;
}

WASM_EXPORT DWORD ahci_get_scratch_size(void) {
    return AHCI_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *ahci_get_out_ptr(void) {
    return g_ahci_out;
}

WASM_EXPORT DWORD ahci_get_out_size(void) {
    return AHCI_OUT_SIZE;
}

/* ---- HBA register decoders ---- */

WASM_EXPORT INT32 ahci_decode_cap(DWORD cap, AhciCapDecoded *out) {
    if (out == NULL) {
        return AHCI_ERR_NULL;
    }
    ahci_zero(out, sizeof(*out));
    out->num_ports     = (cap & AHCI_CAP_NP_MASK) + 1u;
    out->num_cmd_slots = ((cap & AHCI_CAP_NCS_MASK) >> AHCI_CAP_NCS_SHIFT) + 1u;
    out->iss           = (cap & AHCI_CAP_ISS_MASK) >> AHCI_CAP_ISS_SHIFT;
    out->flags         = cap & ~(AHCI_CAP_NP_MASK | AHCI_CAP_NCS_MASK | AHCI_CAP_ISS_MASK);
    out->sxs           = (BYTE)((cap & AHCI_CAP_SXS)   ? 1u : 0u);
    out->ems           = (BYTE)((cap & AHCI_CAP_EMS)   ? 1u : 0u);
    out->cccs          = (BYTE)((cap & AHCI_CAP_CCCS)  ? 1u : 0u);
    out->psc           = (BYTE)((cap & AHCI_CAP_PSC)   ? 1u : 0u);
    out->ssc           = (BYTE)((cap & AHCI_CAP_SSC)   ? 1u : 0u);
    out->pmd           = (BYTE)((cap & AHCI_CAP_PMD)   ? 1u : 0u);
    out->fbss          = (BYTE)((cap & AHCI_CAP_FBSS)  ? 1u : 0u);
    out->spm           = (BYTE)((cap & AHCI_CAP_SPM)   ? 1u : 0u);
    out->sam           = (BYTE)((cap & AHCI_CAP_SAM)   ? 1u : 0u);
    out->sclo          = (BYTE)((cap & AHCI_CAP_SCLO)  ? 1u : 0u);
    out->sal           = (BYTE)((cap & AHCI_CAP_SAL)   ? 1u : 0u);
    out->salp          = (BYTE)((cap & AHCI_CAP_SALP)  ? 1u : 0u);
    out->sss           = (BYTE)((cap & AHCI_CAP_SSS)   ? 1u : 0u);
    out->smps          = (BYTE)((cap & AHCI_CAP_SMPS)  ? 1u : 0u);
    out->ssntf         = (BYTE)((cap & AHCI_CAP_SSNTF) ? 1u : 0u);
    out->sncq          = (BYTE)((cap & AHCI_CAP_SNCQ)  ? 1u : 0u);
    out->s64a          = (BYTE)((cap & AHCI_CAP_S64A)  ? 1u : 0u);
    return AHCI_OK;
}

WASM_EXPORT DWORD ahci_cap_num_ports(DWORD cap) {
    return (cap & AHCI_CAP_NP_MASK) + 1u;
}

WASM_EXPORT DWORD ahci_cap_num_slots(DWORD cap) {
    return ((cap & AHCI_CAP_NCS_MASK) >> AHCI_CAP_NCS_SHIFT) + 1u;
}

WASM_EXPORT DWORD ahci_cap_iss(DWORD cap) {
    return (cap & AHCI_CAP_ISS_MASK) >> AHCI_CAP_ISS_SHIFT;
}

WASM_EXPORT INT32 ahci_decode_ghc(DWORD ghc, AhciGhcDecoded *out) {
    if (out == NULL) {
        return AHCI_ERR_NULL;
    }
    out->hr   = (BYTE)((ghc & AHCI_GHC_HR)   ? 1u : 0u);
    out->ie   = (BYTE)((ghc & AHCI_GHC_IE)   ? 1u : 0u);
    out->mrsm = (BYTE)((ghc & AHCI_GHC_MRSM) ? 1u : 0u);
    out->ae   = (BYTE)((ghc & AHCI_GHC_AE)   ? 1u : 0u);
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_decode_pxcmd(DWORD pxcmd, AhciPxCmdDecoded *out) {
    if (out == NULL) {
        return AHCI_ERR_NULL;
    }
    ahci_zero(out, sizeof(*out));
    out->st    = (BYTE)((pxcmd & AHCI_PXCMD_ST)    ? 1u : 0u);
    out->sud   = (BYTE)((pxcmd & AHCI_PXCMD_SUD)   ? 1u : 0u);
    out->pod   = (BYTE)((pxcmd & AHCI_PXCMD_POD)   ? 1u : 0u);
    out->clo   = (BYTE)((pxcmd & AHCI_PXCMD_CLO)   ? 1u : 0u);
    out->fre   = (BYTE)((pxcmd & AHCI_PXCMD_FRE)   ? 1u : 0u);
    out->ccs   = (BYTE)((pxcmd & AHCI_PXCMD_CCS_MASK) >> AHCI_PXCMD_CCS_SHIFT);
    out->mpss  = (BYTE)((pxcmd & AHCI_PXCMD_MPSS)  ? 1u : 0u);
    out->fr    = (BYTE)((pxcmd & AHCI_PXCMD_FR)    ? 1u : 0u);
    out->cr    = (BYTE)((pxcmd & AHCI_PXCMD_CR)    ? 1u : 0u);
    out->cps   = (BYTE)((pxcmd & AHCI_PXCMD_CPS)   ? 1u : 0u);
    out->pma   = (BYTE)((pxcmd & AHCI_PXCMD_PMA)   ? 1u : 0u);
    out->hpcp  = (BYTE)((pxcmd & AHCI_PXCMD_HPCP)  ? 1u : 0u);
    out->mpsp  = (BYTE)((pxcmd & AHCI_PXCMD_MPSP)  ? 1u : 0u);
    out->cpd   = (BYTE)((pxcmd & AHCI_PXCMD_CPD)   ? 1u : 0u);
    out->esp   = (BYTE)((pxcmd & AHCI_PXCMD_ESP)   ? 1u : 0u);
    out->fbscp = (BYTE)((pxcmd & AHCI_PXCMD_FBSCP) ? 1u : 0u);
    out->apste = (BYTE)((pxcmd & AHCI_PXCMD_APSTE) ? 1u : 0u);
    out->atapi = (BYTE)((pxcmd & AHCI_PXCMD_ATAPI) ? 1u : 0u);
    out->dlae  = (BYTE)((pxcmd & AHCI_PXCMD_DLAE)  ? 1u : 0u);
    out->alpe  = (BYTE)((pxcmd & AHCI_PXCMD_ALPE)  ? 1u : 0u);
    out->asp   = (BYTE)((pxcmd & AHCI_PXCMD_ASP)   ? 1u : 0u);
    out->icc   = (BYTE)((pxcmd & AHCI_PXCMD_ICC_MASK) >> AHCI_PXCMD_ICC_SHIFT);
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_decode_pxtfd(DWORD pxtfd, AhciPxTfdDecoded *out) {
    BYTE sts;
    if (out == NULL) {
        return AHCI_ERR_NULL;
    }
    sts = (BYTE)(pxtfd & AHCI_PXTFD_STS_MASK);
    out->sts      = sts;
    out->err      = (BYTE)((pxtfd & AHCI_PXTFD_ERR_MASK) >> AHCI_PXTFD_ERR_SHIFT);
    out->bsy      = (BYTE)((sts & AHCI_ATA_STS_BSY)  ? 1u : 0u);
    out->drdy     = (BYTE)((sts & AHCI_ATA_STS_DRDY) ? 1u : 0u);
    out->df       = (BYTE)((sts & AHCI_ATA_STS_DF)   ? 1u : 0u);
    out->drq      = (BYTE)((sts & AHCI_ATA_STS_DRQ)  ? 1u : 0u);
    out->err_flag = (BYTE)((sts & AHCI_ATA_STS_ERR)  ? 1u : 0u);
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_decode_pxssts(DWORD pxssts, AhciPxSstsDecoded *out) {
    BYTE det;
    BYTE spd;
    if (out == NULL) {
        return AHCI_ERR_NULL;
    }
    det = (BYTE)(pxssts & AHCI_PXSSTS_DET_MASK);
    spd = (BYTE)((pxssts & AHCI_PXSSTS_SPD_MASK) >> AHCI_PXSSTS_SPD_SHIFT);
    out->det     = det;
    out->spd     = spd;
    out->ipm     = (BYTE)((pxssts & AHCI_PXSSTS_IPM_MASK) >> AHCI_PXSSTS_IPM_SHIFT);
    out->link_up = (BYTE)((det == 3u && spd != 0u) ? 1u : 0u);
    return AHCI_OK;
}

/* ---- Register value human-readable name helpers ---- */

WASM_EXPORT const char *ahci_speed_name(BYTE spd) {
    switch (spd) {
        case 0u: return "None";
        case 1u: return "Gen 1 (1.5 Gbps)";
        case 2u: return "Gen 2 (3.0 Gbps)";
        case 3u: return "Gen 3 (6.0 Gbps)";
        default: return "Reserved";
    }
}

WASM_EXPORT const char *ahci_det_name(BYTE det) {
    switch (det) {
        case 0u: return "No device / No Phy";
        case 1u: return "Device present / No Phy";
        case 3u: return "Device present / Phy established";
        case 4u: return "Phy offline";
        default: return "Reserved";
    }
}

WASM_EXPORT const char *ahci_ipm_name(BYTE ipm) {
    switch (ipm) {
        case 0u: return "Not present / No comm";
        case 1u: return "Active";
        case 2u: return "Partial";
        case 6u: return "Slumber";
        case 8u: return "DevSleep";
        default: return "Reserved";
    }
}

WASM_EXPORT const char *ahci_icc_name(BYTE icc) {
    switch (icc) {
        case 0u: return "No-Op / Idle";
        case 1u: return "Active";
        case 2u: return "Partial";
        case 6u: return "Slumber";
        case 8u: return "DevSleep";
        default: return "Reserved";
    }
}

/* ---- Size helpers ---- */

WASM_EXPORT DWORD ahci_cmd_list_size(DWORD num_slots) {
    if (num_slots == 0u || num_slots > AHCI_MAX_CMD_SLOTS) {
        return 0u;
    }
    return num_slots * AHCI_CMD_HDR_SIZE;
}

WASM_EXPORT DWORD ahci_cmd_table_size(DWORD prdt_entries) {
    if (prdt_entries > AHCI_MAX_PRDT_ENTRIES) {
        return 0u;
    }
    return AHCI_CMD_TBL_HDR_SIZE + (prdt_entries * AHCI_PRDT_ENTRY_SIZE);
}

/* ---- 32-byte Command Header encode / decode (AHCI 1.3.1 Section 4.2.2) ---- */

WASM_EXPORT INT32 ahci_cmd_header_encode(const AhciCmdHeader *hdr, BYTE *out, DWORD out_len) {
    DWORD dw0;
    if (hdr == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (out_len < AHCI_CMD_HDR_SIZE) {
        return AHCI_ERR_SIZE;
    }
    if (hdr->cfl < 2u || hdr->cfl > 16u) {
        return AHCI_ERR_BAD_PARAM;
    }
    if (hdr->pmp > 15u) {
        return AHCI_ERR_BAD_PARAM;
    }
    if ((hdr->ctba_lo & 0x7Fu) != 0u) {
        /* AHCI 1.3.1 Section 4.2.2: CTBA must be 128-byte aligned. */
        return AHCI_ERR_ALIGN;
    }

    dw0 = (DWORD)(hdr->cfl & 0x1Fu);
    if (hdr->atapi)      dw0 |= AHCI_CMDHDR_ATAPI;
    if (hdr->write)      dw0 |= AHCI_CMDHDR_WRITE;
    if (hdr->prefetch)   dw0 |= AHCI_CMDHDR_PREFETCH;
    if (hdr->reset)      dw0 |= AHCI_CMDHDR_RESET;
    if (hdr->bist)       dw0 |= AHCI_CMDHDR_BIST;
    if (hdr->clear_busy) dw0 |= AHCI_CMDHDR_CLEAR_BUSY;
    dw0 |= ((DWORD)(hdr->pmp & 0x0Fu)) << AHCI_CMDHDR_PMP_SHIFT;
    dw0 |= ((DWORD)hdr->prdtl) << AHCI_CMDHDR_PRDTL_SHIFT;

    ahci_zero(out, AHCI_CMD_HDR_SIZE);
    write_le32(out + 0x00u, dw0);
    write_le32(out + 0x04u, hdr->prdbc);
    write_le32(out + 0x08u, hdr->ctba_lo);
    write_le32(out + 0x0Cu, hdr->ctba_hi);
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_cmd_header_decode(const BYTE *buf, DWORD buf_len, AhciCmdHeader *out) {
    DWORD dw0;
    if (buf == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (buf_len < AHCI_CMD_HDR_SIZE) {
        return AHCI_ERR_SIZE;
    }
    dw0 = read_le32(buf + 0x00u);
    ahci_zero(out, sizeof(*out));
    out->cfl        = (BYTE)(dw0 & AHCI_CMDHDR_CFL_MASK);
    out->atapi      = (BYTE)((dw0 & AHCI_CMDHDR_ATAPI)      ? 1u : 0u);
    out->write      = (BYTE)((dw0 & AHCI_CMDHDR_WRITE)      ? 1u : 0u);
    out->prefetch   = (BYTE)((dw0 & AHCI_CMDHDR_PREFETCH)   ? 1u : 0u);
    out->reset      = (BYTE)((dw0 & AHCI_CMDHDR_RESET)      ? 1u : 0u);
    out->bist       = (BYTE)((dw0 & AHCI_CMDHDR_BIST)       ? 1u : 0u);
    out->clear_busy = (BYTE)((dw0 & AHCI_CMDHDR_CLEAR_BUSY) ? 1u : 0u);
    out->pmp        = (BYTE)((dw0 & AHCI_CMDHDR_PMP_MASK) >> AHCI_CMDHDR_PMP_SHIFT);
    out->prdtl      = (WORD)(dw0 >> AHCI_CMDHDR_PRDTL_SHIFT);
    out->prdbc      = read_le32(buf + 0x04u);
    out->ctba_lo    = read_le32(buf + 0x08u);
    out->ctba_hi    = read_le32(buf + 0x0Cu);
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_cmd_header_pack(
    BYTE  cfl,
    BYTE  atapi,
    BYTE  write,
    BYTE  prefetch,
    BYTE  reset,
    BYTE  clear_busy,
    BYTE  pmp,
    WORD  prdtl,
    DWORD prdbc,
    DWORD ctba_lo,
    DWORD ctba_hi,
    BYTE *out,
    DWORD out_len
) {
    AhciCmdHeader hdr;
    ahci_zero(&hdr, sizeof(hdr));
    hdr.cfl        = cfl;
    hdr.atapi      = atapi;
    hdr.write      = write;
    hdr.prefetch   = prefetch;
    hdr.reset      = reset;
    hdr.clear_busy = clear_busy;
    hdr.pmp        = pmp;
    hdr.prdtl      = prdtl;
    hdr.prdbc      = prdbc;
    hdr.ctba_lo    = ctba_lo;
    hdr.ctba_hi    = ctba_hi;
    return ahci_cmd_header_encode(&hdr, out, out_len);
}

/* ---- 16-byte PRDT Entry encode / decode (AHCI 1.3.1 Section 4.2.3.3) ---- */

WASM_EXPORT INT32 ahci_prdt_encode(const AhciPrdtEntry *entry, BYTE *out, DWORD out_len) {
    DWORD dbc_raw;
    DWORD dw3;
    if (entry == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (out_len < AHCI_PRDT_ENTRY_SIZE) {
        return AHCI_ERR_SIZE;
    }
    if ((entry->dba_lo & 1u) != 0u) {
        /* AHCI 1.3.1 Section 4.2.3.3: DBA must be word (2-byte) aligned. */
        return AHCI_ERR_ALIGN;
    }
    if (entry->byte_count == 0u || entry->byte_count > AHCI_PRDT_MAX_BYTES) {
        return AHCI_ERR_BAD_PARAM;
    }
    if ((entry->byte_count & 1u) != 0u) {
        /* AHCI 1.3.1 Section 4.2.3.3: DBC bit 0 must be 1 (even byte count). */
        return AHCI_ERR_BAD_PARAM;
    }
    dbc_raw = entry->byte_count - 1u;
    dw3 = dbc_raw & AHCI_PRDT_MAX_DBC_RAW;
    if (entry->ioc) {
        dw3 |= (1u << 31);
    }
    write_le32(out + 0x00u, entry->dba_lo);
    write_le32(out + 0x04u, entry->dba_hi);
    write_le32(out + 0x08u, 0u);
    write_le32(out + 0x0Cu, dw3);
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_prdt_decode(const BYTE *buf, DWORD buf_len, AhciPrdtEntry *out) {
    DWORD dw3;
    if (buf == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (buf_len < AHCI_PRDT_ENTRY_SIZE) {
        return AHCI_ERR_SIZE;
    }
    dw3 = read_le32(buf + 0x0Cu);
    out->dba_lo     = read_le32(buf + 0x00u);
    out->dba_hi     = read_le32(buf + 0x04u);
    out->byte_count = (dw3 & AHCI_PRDT_MAX_DBC_RAW) + 1u;
    out->ioc        = (BYTE)((dw3 >> 31) & 1u);
    out->pad[0]     = 0u;
    out->pad[1]     = 0u;
    out->pad[2]     = 0u;
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_prdt_pack(
    DWORD dba_lo,
    DWORD dba_hi,
    DWORD byte_count,
    BYTE  ioc,
    BYTE *out,
    DWORD out_len
) {
    AhciPrdtEntry entry;
    entry.dba_lo     = dba_lo;
    entry.dba_hi     = dba_hi;
    entry.byte_count = byte_count;
    entry.ioc        = ioc;
    entry.pad[0]     = 0u;
    entry.pad[1]     = 0u;
    entry.pad[2]     = 0u;
    return ahci_prdt_encode(&entry, out, out_len);
}

WASM_EXPORT INT32 ahci_prdt_sum_bytes(
    const BYTE *prdt_buf,
    DWORD       prdt_buf_len,
    DWORD       entry_count,
    QWORD      *out_total
) {
    QWORD total = 0u;
    DWORD i;
    if (prdt_buf == NULL || out_total == NULL) {
        return AHCI_ERR_NULL;
    }
    if (entry_count > AHCI_MAX_PRDT_ENTRIES) {
        return AHCI_ERR_BAD_PARAM;
    }
    if (entry_count > (prdt_buf_len / AHCI_PRDT_ENTRY_SIZE)) {
        return AHCI_ERR_SIZE;
    }
    for (i = 0u; i < entry_count; i++) {
        DWORD dw3 = read_le32(prdt_buf + (i * AHCI_PRDT_ENTRY_SIZE) + 0x0Cu);
        QWORD bytes = (QWORD)((dw3 & AHCI_PRDT_MAX_DBC_RAW) + 1u);
        if (total > (QWORD)(~0ULL) - bytes) {
            return AHCI_ERR_OVERFLOW;
        }
        total += bytes;
    }
    *out_total = total;
    return AHCI_OK;
}

/* ---- SATA 3.5 FIS Metadata Helpers ---- */

WASM_EXPORT DWORD ahci_fis_size(BYTE fis_type) {
    switch (fis_type) {
        case SATA_FIS_TYPE_REG_H2D:   return SATA_FIS_LEN_REG_H2D;
        case SATA_FIS_TYPE_REG_D2H:   return SATA_FIS_LEN_REG_D2H;
        case SATA_FIS_TYPE_DMA_ACT:   return SATA_FIS_LEN_DMA_ACT;
        case SATA_FIS_TYPE_DMA_SETUP: return SATA_FIS_LEN_DMA_SETUP;
        case SATA_FIS_TYPE_BIST:      return SATA_FIS_LEN_BIST;
        case SATA_FIS_TYPE_PIO_SETUP: return SATA_FIS_LEN_PIO_SETUP;
        case SATA_FIS_TYPE_DEV_BITS:  return SATA_FIS_LEN_DEV_BITS;
        default:                      return 0u;
    }
}

WASM_EXPORT const char *ahci_fis_type_name(BYTE fis_type) {
    switch (fis_type) {
        case SATA_FIS_TYPE_REG_H2D:   return "Register H2D";
        case SATA_FIS_TYPE_REG_D2H:   return "Register D2H";
        case SATA_FIS_TYPE_DMA_ACT:   return "DMA Activate";
        case SATA_FIS_TYPE_DMA_SETUP: return "DMA Setup";
        case SATA_FIS_TYPE_DATA:      return "Data";
        case SATA_FIS_TYPE_BIST:      return "BIST Activate";
        case SATA_FIS_TYPE_PIO_SETUP: return "PIO Setup";
        case SATA_FIS_TYPE_DEV_BITS:  return "Set Device Bits";
        default:                      return "Unknown FIS";
    }
}

/* ---- Register H2D FIS (0x27, 20 bytes) ---- */

WASM_EXPORT INT32 ahci_fis_reg_h2d_encode(const SataFisRegH2D *fis, BYTE *out, DWORD out_len) {
    if (fis == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (out_len < SATA_FIS_LEN_REG_H2D) {
        return AHCI_ERR_SIZE;
    }
    if (fis->pmp > 15u) {
        return AHCI_ERR_BAD_PARAM;
    }
    ahci_zero(out, SATA_FIS_LEN_REG_H2D);
    out[0]  = SATA_FIS_TYPE_REG_H2D;
    out[1]  = (BYTE)((fis->pmp & 0x0Fu) | (fis->is_cmd ? 0x80u : 0x00u));
    out[2]  = fis->command;
    out[3]  = (BYTE)(fis->features & 0xFFu);
    write_lba48(out, fis->lba);
    out[7]  = fis->device;
    out[11] = (BYTE)((fis->features >> 8) & 0xFFu);
    out[12] = (BYTE)(fis->count & 0xFFu);
    out[13] = (BYTE)((fis->count >> 8) & 0xFFu);
    out[14] = fis->icc;
    out[15] = fis->control;
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_fis_reg_h2d_decode(const BYTE *buf, DWORD buf_len, SataFisRegH2D *out) {
    if (buf == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (buf_len < SATA_FIS_LEN_REG_H2D) {
        return AHCI_ERR_SIZE;
    }
    if (buf[0] != SATA_FIS_TYPE_REG_H2D) {
        return AHCI_ERR_BAD_FIS_TYPE;
    }
    ahci_zero(out, sizeof(*out));
    out->pmp      = (BYTE)(buf[1] & 0x0Fu);
    out->is_cmd   = (BYTE)((buf[1] & 0x80u) ? 1u : 0u);
    out->command  = buf[2];
    out->features = (WORD)((WORD)buf[3] | ((WORD)buf[11] << 8));
    out->lba      = read_lba48(buf);
    out->device   = buf[7];
    out->count    = (WORD)((WORD)buf[12] | ((WORD)buf[13] << 8));
    out->icc      = buf[14];
    out->control  = buf[15];
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_fis_reg_h2d_build(
    BYTE  command,
    DWORD lba_lo,
    DWORD lba_hi,
    WORD  count,
    WORD  features,
    BYTE  device,
    BYTE  pmp,
    BYTE  is_cmd,
    BYTE *out,
    DWORD out_len
) {
    SataFisRegH2D fis;
    ahci_zero(&fis, sizeof(fis));
    fis.command  = command;
    fis.lba      = (QWORD)lba_lo | (((QWORD)(lba_hi & 0xFFFFu)) << 32);
    fis.count    = count;
    fis.features = features;
    fis.device   = device;
    fis.pmp      = pmp;
    fis.is_cmd   = is_cmd;
    return ahci_fis_reg_h2d_encode(&fis, out, out_len);
}

/* ---- Register D2H FIS (0x34, 20 bytes) ---- */

WASM_EXPORT INT32 ahci_fis_reg_d2h_encode(const SataFisRegD2H *fis, BYTE *out, DWORD out_len) {
    if (fis == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (out_len < SATA_FIS_LEN_REG_D2H) {
        return AHCI_ERR_SIZE;
    }
    if (fis->pmp > 15u) {
        return AHCI_ERR_BAD_PARAM;
    }
    ahci_zero(out, SATA_FIS_LEN_REG_D2H);
    out[0]  = SATA_FIS_TYPE_REG_D2H;
    out[1]  = (BYTE)((fis->pmp & 0x0Fu) | (fis->irq ? 0x40u : 0x00u));
    out[2]  = fis->status;
    out[3]  = fis->error;
    write_lba48(out, fis->lba);
    out[7]  = fis->device;
    out[12] = (BYTE)(fis->count & 0xFFu);
    out[13] = (BYTE)((fis->count >> 8) & 0xFFu);
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_fis_reg_d2h_decode(const BYTE *buf, DWORD buf_len, SataFisRegD2H *out) {
    if (buf == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (buf_len < SATA_FIS_LEN_REG_D2H) {
        return AHCI_ERR_SIZE;
    }
    if (buf[0] != SATA_FIS_TYPE_REG_D2H) {
        return AHCI_ERR_BAD_FIS_TYPE;
    }
    ahci_zero(out, sizeof(*out));
    out->pmp    = (BYTE)(buf[1] & 0x0Fu);
    out->irq    = (BYTE)((buf[1] & 0x40u) ? 1u : 0u);
    out->status = buf[2];
    out->error  = buf[3];
    out->lba    = read_lba48(buf);
    out->device = buf[7];
    out->count  = (WORD)((WORD)buf[12] | ((WORD)buf[13] << 8));
    return AHCI_OK;
}

/* ---- PIO Setup FIS (0x5F, 20 bytes) ---- */

WASM_EXPORT INT32 ahci_fis_pio_setup_encode(const SataFisPioSetup *fis, BYTE *out, DWORD out_len) {
    if (fis == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (out_len < SATA_FIS_LEN_PIO_SETUP) {
        return AHCI_ERR_SIZE;
    }
    if (fis->pmp > 15u) {
        return AHCI_ERR_BAD_PARAM;
    }
    ahci_zero(out, SATA_FIS_LEN_PIO_SETUP);
    out[0]  = SATA_FIS_TYPE_PIO_SETUP;
    out[1]  = (BYTE)((fis->pmp & 0x0Fu)
            | (fis->dir_d2h ? 0x20u : 0x00u)
            | (fis->irq     ? 0x40u : 0x00u));
    out[2]  = fis->status;
    out[3]  = fis->error;
    write_lba48(out, fis->lba);
    out[7]  = fis->device;
    out[12] = (BYTE)(fis->count & 0xFFu);
    out[13] = (BYTE)((fis->count >> 8) & 0xFFu);
    out[15] = fis->e_status;
    write_le16(out + 16u, fis->transfer_count);
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_fis_pio_setup_decode(const BYTE *buf, DWORD buf_len, SataFisPioSetup *out) {
    if (buf == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (buf_len < SATA_FIS_LEN_PIO_SETUP) {
        return AHCI_ERR_SIZE;
    }
    if (buf[0] != SATA_FIS_TYPE_PIO_SETUP) {
        return AHCI_ERR_BAD_FIS_TYPE;
    }
    ahci_zero(out, sizeof(*out));
    out->pmp            = (BYTE)(buf[1] & 0x0Fu);
    out->dir_d2h        = (BYTE)((buf[1] & 0x20u) ? 1u : 0u);
    out->irq            = (BYTE)((buf[1] & 0x40u) ? 1u : 0u);
    out->status         = buf[2];
    out->error          = buf[3];
    out->lba            = read_lba48(buf);
    out->device         = buf[7];
    out->count          = (WORD)((WORD)buf[12] | ((WORD)buf[13] << 8));
    out->e_status       = buf[15];
    out->transfer_count = read_le16(buf + 16u);
    return AHCI_OK;
}

/* ---- DMA Setup FIS (0x41, 28 bytes) ---- */

WASM_EXPORT INT32 ahci_fis_dma_setup_encode(const SataFisDmaSetup *fis, BYTE *out, DWORD out_len) {
    if (fis == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (out_len < SATA_FIS_LEN_DMA_SETUP) {
        return AHCI_ERR_SIZE;
    }
    if (fis->pmp > 15u) {
        return AHCI_ERR_BAD_PARAM;
    }
    if ((fis->dma_buf_offset & 3u) != 0u) {
        /* SATA 3.5 Section 10.3.7: DMA Buffer Offset bits [1:0] must be 0. */
        return AHCI_ERR_ALIGN;
    }
    if ((fis->dma_xfer_count & 1u) != 0u) {
        /* SATA 3.5 Section 10.3.7: DMA Transfer Count bit 0 must be 0. */
        return AHCI_ERR_BAD_PARAM;
    }
    ahci_zero(out, SATA_FIS_LEN_DMA_SETUP);
    out[0] = SATA_FIS_TYPE_DMA_SETUP;
    out[1] = (BYTE)((fis->pmp & 0x0Fu)
           | (fis->auto_activate ? 0x10u : 0x00u)
           | (fis->dir_d2h       ? 0x20u : 0x00u)
           | (fis->irq           ? 0x40u : 0x00u));
    write_le32(out + 4u,  fis->dma_buf_id_lo);
    write_le32(out + 8u,  fis->dma_buf_id_hi);
    write_le32(out + 16u, fis->dma_buf_offset);
    write_le32(out + 20u, fis->dma_xfer_count);
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_fis_dma_setup_decode(const BYTE *buf, DWORD buf_len, SataFisDmaSetup *out) {
    if (buf == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (buf_len < SATA_FIS_LEN_DMA_SETUP) {
        return AHCI_ERR_SIZE;
    }
    if (buf[0] != SATA_FIS_TYPE_DMA_SETUP) {
        return AHCI_ERR_BAD_FIS_TYPE;
    }
    ahci_zero(out, sizeof(*out));
    out->pmp            = (BYTE)(buf[1] & 0x0Fu);
    out->auto_activate  = (BYTE)((buf[1] & 0x10u) ? 1u : 0u);
    out->dir_d2h        = (BYTE)((buf[1] & 0x20u) ? 1u : 0u);
    out->irq            = (BYTE)((buf[1] & 0x40u) ? 1u : 0u);
    out->dma_buf_id_lo  = read_le32(buf + 4u);
    out->dma_buf_id_hi  = read_le32(buf + 8u);
    out->dma_buf_offset = read_le32(buf + 16u);
    out->dma_xfer_count = read_le32(buf + 20u);
    return AHCI_OK;
}

/* ---- Set Device Bits FIS (0xA1, 8 bytes) ---- */

WASM_EXPORT INT32 ahci_fis_dev_bits_encode(const SataFisDevBits *fis, BYTE *out, DWORD out_len) {
    if (fis == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (out_len < SATA_FIS_LEN_DEV_BITS) {
        return AHCI_ERR_SIZE;
    }
    if (fis->pmp > 15u) {
        return AHCI_ERR_BAD_PARAM;
    }
    ahci_zero(out, SATA_FIS_LEN_DEV_BITS);
    out[0] = SATA_FIS_TYPE_DEV_BITS;
    out[1] = (BYTE)((fis->pmp & 0x0Fu)
           | (fis->irq          ? 0x40u : 0x00u)
           | (fis->notification ? 0x80u : 0x00u));
    out[2] = (BYTE)((fis->status_lo & 0x07u) | ((fis->status_hi & 0x07u) << 4));
    out[3] = fis->error;
    write_le32(out + 4u, fis->sactive);
    return AHCI_OK;
}

WASM_EXPORT INT32 ahci_fis_dev_bits_decode(const BYTE *buf, DWORD buf_len, SataFisDevBits *out) {
    if (buf == NULL || out == NULL) {
        return AHCI_ERR_NULL;
    }
    if (buf_len < SATA_FIS_LEN_DEV_BITS) {
        return AHCI_ERR_SIZE;
    }
    if (buf[0] != SATA_FIS_TYPE_DEV_BITS) {
        return AHCI_ERR_BAD_FIS_TYPE;
    }
    ahci_zero(out, sizeof(*out));
    out->pmp          = (BYTE)(buf[1] & 0x0Fu);
    out->irq          = (BYTE)((buf[1] & 0x40u) ? 1u : 0u);
    out->notification = (BYTE)((buf[1] & 0x80u) ? 1u : 0u);
    out->status_lo    = (BYTE)(buf[2] & 0x07u);
    out->status_hi    = (BYTE)((buf[2] >> 4) & 0x07u);
    out->error        = buf[3];
    out->sactive      = read_le32(buf + 4u);
    return AHCI_OK;
}

/* ---- ATA Command Opcode Name Table & Helpers ---- */

WASM_EXPORT const char *ahci_ata_cmd_name(BYTE cmd) {
    switch (cmd) {
        case ATA_CMD_NOP:                   return "NOP";
        case ATA_CMD_DATA_SET_MGMT:         return "DATA SET MANAGEMENT";
        case ATA_CMD_DEVICE_RESET:          return "DEVICE RESET";
        case ATA_CMD_READ_SECTORS:          return "READ SECTORS";
        case ATA_CMD_READ_SECTORS_EXT:      return "READ SECTORS EXT";
        case ATA_CMD_READ_DMA_EXT:          return "READ DMA EXT";
        case ATA_CMD_READ_NATIVE_MAX_EXT:   return "READ NATIVE MAX ADDRESS EXT";
        case ATA_CMD_READ_MULTIPLE_EXT:     return "READ MULTIPLE EXT";
        case ATA_CMD_READ_LOG_EXT:          return "READ LOG EXT";
        case ATA_CMD_WRITE_SECTORS:         return "WRITE SECTORS";
        case ATA_CMD_WRITE_SECTORS_EXT:     return "WRITE SECTORS EXT";
        case ATA_CMD_WRITE_DMA_EXT:         return "WRITE DMA EXT";
        case ATA_CMD_SET_MAX_ADDR_EXT:      return "SET MAX ADDRESS EXT";
        case ATA_CMD_WRITE_MULTIPLE_EXT:    return "WRITE MULTIPLE EXT";
        case ATA_CMD_WRITE_LOG_EXT:         return "WRITE LOG EXT";
        case ATA_CMD_READ_VERIFY:           return "READ VERIFY SECTORS";
        case ATA_CMD_READ_VERIFY_EXT:       return "READ VERIFY SECTORS EXT";
        case ATA_CMD_READ_LOG_DMA_EXT:      return "READ LOG DMA EXT";
        case ATA_CMD_WRITE_LOG_DMA_EXT:     return "WRITE LOG DMA EXT";
        case ATA_CMD_READ_FPDMA_QUEUED:     return "READ FPDMA QUEUED";
        case ATA_CMD_WRITE_FPDMA_QUEUED:    return "WRITE FPDMA QUEUED";
        case ATA_CMD_EXEC_DEV_DIAG:         return "EXECUTE DEVICE DIAGNOSTIC";
        case ATA_CMD_PACKET:                return "PACKET";
        case ATA_CMD_IDENTIFY_PACKET:       return "IDENTIFY PACKET DEVICE";
        case ATA_CMD_SMART:                 return "SMART";
        case ATA_CMD_READ_MULTIPLE:         return "READ MULTIPLE";
        case ATA_CMD_WRITE_MULTIPLE:        return "WRITE MULTIPLE";
        case ATA_CMD_SET_MULTIPLE_MODE:     return "SET MULTIPLE MODE";
        case ATA_CMD_READ_DMA:              return "READ DMA";
        case ATA_CMD_WRITE_DMA:             return "WRITE DMA";
        case ATA_CMD_STANDBY_IMMEDIATE:     return "STANDBY IMMEDIATE";
        case ATA_CMD_IDLE_IMMEDIATE:        return "IDLE IMMEDIATE";
        case ATA_CMD_STANDBY:               return "STANDBY";
        case ATA_CMD_IDLE:                  return "IDLE";
        case ATA_CMD_READ_BUFFER:           return "READ BUFFER";
        case ATA_CMD_CHECK_POWER_MODE:      return "CHECK POWER MODE";
        case ATA_CMD_SLEEP:                 return "SLEEP";
        case ATA_CMD_FLUSH_CACHE:           return "FLUSH CACHE";
        case ATA_CMD_WRITE_BUFFER:          return "WRITE BUFFER";
        case ATA_CMD_FLUSH_CACHE_EXT:       return "FLUSH CACHE EXT";
        case ATA_CMD_IDENTIFY:              return "IDENTIFY DEVICE";
        case ATA_CMD_SET_FEATURES:          return "SET FEATURES";
        case ATA_CMD_SECURITY_SET_PWD:      return "SECURITY SET PASSWORD";
        case ATA_CMD_SECURITY_UNLOCK:       return "SECURITY UNLOCK";
        case ATA_CMD_SECURITY_ERASE_PREP:   return "SECURITY ERASE PREPARE";
        case ATA_CMD_SECURITY_ERASE_UNIT:   return "SECURITY ERASE UNIT";
        case ATA_CMD_SECURITY_FREEZE_LOCK:  return "SECURITY FREEZE LOCK";
        case ATA_CMD_READ_NATIVE_MAX:       return "READ NATIVE MAX ADDRESS";
        default:                            return "UNKNOWN ATA COMMAND";
    }
}

WASM_EXPORT DWORD ahci_ata_cmd_name_len(BYTE cmd) {
    return (DWORD)ahci_cstr_len(ahci_ata_cmd_name(cmd));
}

WASM_EXPORT BYTE ahci_ata_cmd_is_48bit(BYTE cmd) {
    switch (cmd) {
        case ATA_CMD_READ_SECTORS_EXT:
        case ATA_CMD_READ_DMA_EXT:
        case ATA_CMD_READ_NATIVE_MAX_EXT:
        case ATA_CMD_READ_MULTIPLE_EXT:
        case ATA_CMD_READ_LOG_EXT:
        case ATA_CMD_WRITE_SECTORS_EXT:
        case ATA_CMD_WRITE_DMA_EXT:
        case ATA_CMD_SET_MAX_ADDR_EXT:
        case ATA_CMD_WRITE_MULTIPLE_EXT:
        case ATA_CMD_WRITE_LOG_EXT:
        case ATA_CMD_READ_VERIFY_EXT:
        case ATA_CMD_READ_LOG_DMA_EXT:
        case ATA_CMD_WRITE_LOG_DMA_EXT:
        case ATA_CMD_READ_FPDMA_QUEUED:
        case ATA_CMD_WRITE_FPDMA_QUEUED:
        case ATA_CMD_FLUSH_CACHE_EXT:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT BYTE ahci_ata_cmd_is_ncq(BYTE cmd) {
    return (cmd == ATA_CMD_READ_FPDMA_QUEUED || cmd == ATA_CMD_WRITE_FPDMA_QUEUED) ? 1u : 0u;
}

WASM_EXPORT BYTE ahci_ata_cmd_is_dma(BYTE cmd) {
    switch (cmd) {
        case ATA_CMD_DATA_SET_MGMT:
        case ATA_CMD_READ_DMA:
        case ATA_CMD_WRITE_DMA:
        case ATA_CMD_READ_DMA_EXT:
        case ATA_CMD_WRITE_DMA_EXT:
        case ATA_CMD_READ_LOG_DMA_EXT:
        case ATA_CMD_WRITE_LOG_DMA_EXT:
        case ATA_CMD_READ_FPDMA_QUEUED:
        case ATA_CMD_WRITE_FPDMA_QUEUED:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT INT32 ahci_fis_reg_h2d_extract_lba48(
    const BYTE *buf,
    DWORD       buf_len,
    DWORD      *out_lba_lo,
    DWORD      *out_lba_hi,
    WORD       *out_count
) {
    QWORD lba;
    if (buf == NULL || out_lba_lo == NULL || out_lba_hi == NULL || out_count == NULL) {
        return AHCI_ERR_NULL;
    }
    if (buf_len < SATA_FIS_LEN_REG_H2D) {
        return AHCI_ERR_SIZE;
    }
    if (buf[0] != SATA_FIS_TYPE_REG_H2D) {
        return AHCI_ERR_BAD_FIS_TYPE;
    }
    lba = read_lba48(buf);
    *out_lba_lo = (DWORD)(lba & 0xFFFFFFFFu);
    *out_lba_hi = (DWORD)((lba >> 32) & 0xFFFFu);
    *out_count  = (WORD)((WORD)buf[12] | ((WORD)buf[13] << 8));
    return AHCI_OK;
}
