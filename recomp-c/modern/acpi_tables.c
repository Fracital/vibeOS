/*
 * Standalone freestanding wasm32 ACPI 6.5 firmware table parser, builder,
 * and modulo-256 checksum verifier.
 *
 * Implements ACPI 6.5 specification structures:
 *   - Modulo-256 checksum compute, verify, and write helpers.
 *   - RSDP v1 (20 B) and v2+ (36 B) parser and builder ("RSD PTR ").
 *   - Standard 36-byte SDT header parser, writer, and validator
 *     (including DSDT/SSDT header validation).
 *   - RSDT (32-bit entries) and XSDT (64-bit entries) walker and builder.
 *   - MADT/APIC subtable walker and builder for types:
 *       0: Processor Local APIC
 *       1: I/O APIC
 *       2: Interrupt Source Override
 *       3: NMI Source
 *       4: Local APIC NMI
 *       5: Local APIC Address Override
 *       9: Processor Local x2APIC
 *   - MCFG PCIe ECAM allocation table walker and builder.
 *   - HPET header parser and builder (with 12-byte GAS).
 *   - FADT/FACP basic field extractor and builder.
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

#define ACPI_MODULE_VERSION         0x00060500u /* ACPI 6.5 */

/* ---- Error / status codes ---- */

#define ACPI_OK                     0
#define ACPI_ERR_NULL               (-1)
#define ACPI_ERR_SIZE               (-2)
#define ACPI_ERR_SIGNATURE          (-3)
#define ACPI_ERR_CHECKSUM           (-4)
#define ACPI_ERR_EXT_CHECKSUM       (-5)
#define ACPI_ERR_REVISION           (-6)
#define ACPI_ERR_SUBTABLE_LEN       (-7)
#define ACPI_ERR_OVERFLOW           (-8)
#define ACPI_ERR_INDEX              (-9)
#define ACPI_ERR_NO_DATA            (-10)
#define ACPI_ERR_CAPACITY           (-11)

/* ---- ACPI table sizes and offsets ---- */

#define ACPI_RSDP_V1_SIZE           20u
#define ACPI_RSDP_V2_SIZE           36u
#define ACPI_SDT_HDR_SIZE           36u
#define ACPI_MADT_HDR_SIZE          44u /* 36 SDT + 4 lapic_addr + 4 flags */
#define ACPI_MCFG_HDR_SIZE          44u /* 36 SDT + 8 reserved */
#define ACPI_MCFG_ENTRY_SIZE        16u
#define ACPI_HPET_MIN_SIZE          56u
#define ACPI_FADT_V1_SIZE           116u
#define ACPI_FADT_V2_MIN_SIZE       148u
#define ACPI_FADT_V6_SIZE           276u

#define ACPI_GAS_SIZE               12u

/* MADT Interrupt Controller Structure (ICS) types */
#define ACPI_MADT_TYPE_LAPIC        0u
#define ACPI_MADT_TYPE_IOAPIC       1u
#define ACPI_MADT_TYPE_ISO          2u
#define ACPI_MADT_TYPE_NMI_SRC      3u
#define ACPI_MADT_TYPE_LAPIC_NMI    4u
#define ACPI_MADT_TYPE_LAPIC_OVR    5u
#define ACPI_MADT_TYPE_X2APIC       9u

/* MADT subtable minimum lengths */
#define ACPI_MADT_LEN_LAPIC         8u
#define ACPI_MADT_LEN_IOAPIC        12u
#define ACPI_MADT_LEN_ISO           10u
#define ACPI_MADT_LEN_NMI_SRC       8u
#define ACPI_MADT_LEN_LAPIC_NMI     6u
#define ACPI_MADT_LEN_LAPIC_OVR     12u
#define ACPI_MADT_LEN_X2APIC        16u

/* Static pool capacities */
#define ACPI_SCRATCH_CAP            65536u
#define ACPI_MAX_SDT_ENTRIES        256u
#define ACPI_MAX_MADT_LAPIC         256u
#define ACPI_MAX_MADT_IOAPIC        32u
#define ACPI_MAX_MADT_ISO           64u
#define ACPI_MAX_MADT_NMI_SRC       32u
#define ACPI_MAX_MADT_LAPIC_NMI     64u
#define ACPI_MAX_MADT_LAPIC_OVR     8u
#define ACPI_MAX_MADT_X2APIC        256u
#define ACPI_MAX_MCFG_ENTRIES       64u

/* Signature 4-byte LE constants */
#define ACPI_SIG_RSDT               0x54445352u /* "RSDT" */
#define ACPI_SIG_XSDT               0x54445358u /* "XSDT" */
#define ACPI_SIG_FADT               0x50434146u /* "FACP" */
#define ACPI_SIG_MADT               0x43495041u /* "APIC" */
#define ACPI_SIG_MCFG               0x4746434Du /* "MCFG" */
#define ACPI_SIG_HPET               0x54455048u /* "HPET" */
#define ACPI_SIG_DSDT               0x54445344u /* "DSDT" */
#define ACPI_SIG_SSDT               0x54445353u /* "SSDT" */

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void acpi_zero(void *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void acpi_copy(BYTE *dst, const BYTE *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0u; i < n; i++) {
        d[i] = src[i];
    }
}

INTERNAL INT32 acpi_memeq(const BYTE *a, const BYTE *b, DWORD n) {
    DWORD i;
    for (i = 0u; i < n; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL WORD rd_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd_le32(const BYTE *p) {
    return (DWORD)p[0]
        | ((DWORD)p[1] << 8)
        | ((DWORD)p[2] << 16)
        | ((DWORD)p[3] << 24);
}

INTERNAL QWORD rd_le64(const BYTE *p) {
    return (QWORD)rd_le32(p) | ((QWORD)rd_le32(p + 4) << 32);
}

INTERNAL void wr_le16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr_le32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void wr_le64(BYTE *p, QWORD v) {
    wr_le32(p, (DWORD)(v & 0xFFFFFFFFu));
    wr_le32(p + 4, (DWORD)((v >> 32) & 0xFFFFFFFFu));
}

/* ---- Parsed structure definitions ---- */

typedef struct {
    BYTE  valid;
    BYTE  revision;
    BYTE  checksum;
    BYTE  ext_checksum;
    BYTE  oem_id[6];
    DWORD rsdt_addr;
    DWORD length;
    QWORD xsdt_addr;
} AcpiRsdpInfo;

typedef struct {
    BYTE  valid;
    BYTE  revision;
    BYTE  checksum;
    DWORD signature;
    DWORD length;
    BYTE  oem_id[6];
    BYTE  oem_table_id[8];
    DWORD oem_revision;
    DWORD creator_id;
    DWORD creator_revision;
} AcpiSdtHdr;

typedef struct {
    BYTE  apic_proc_uid;
    BYTE  apic_id;
    DWORD flags;
} AcpiMadtLapic;

typedef struct {
    BYTE  ioapic_id;
    BYTE  reserved;
    DWORD ioapic_addr;
    DWORD gsi_base;
} AcpiMadtIoapic;

typedef struct {
    BYTE  bus;
    BYTE  source_irq;
    DWORD gsi;
    WORD  flags;
} AcpiMadtIso;

typedef struct {
    WORD  flags;
    DWORD gsi;
} AcpiMadtNmiSrc;

typedef struct {
    BYTE  apic_proc_uid;
    WORD  flags;
    BYTE  lint;
} AcpiMadtLapicNmi;

typedef struct {
    QWORD local_apic_addr;
} AcpiMadtLapicOvr;

typedef struct {
    DWORD x2apic_id;
    DWORD flags;
    DWORD acpi_proc_uid;
} AcpiMadtX2apic;

typedef struct {
    QWORD base_addr;
    WORD  segment_group;
    BYTE  start_bus;
    BYTE  end_bus;
} AcpiMcfgEntry;

typedef struct {
    BYTE  valid;
    DWORD event_timer_block_id;
    BYTE  hw_rev_id;
    BYTE  comparator_count;
    BYTE  count_size_cap;
    BYTE  legacy_replacement;
    WORD  pci_vendor_id;
    BYTE  addr_space_id;
    BYTE  reg_bit_width;
    BYTE  reg_bit_offset;
    BYTE  access_size;
    QWORD address;
    BYTE  hpet_number;
    WORD  min_clock_tick;
    BYTE  page_protection;
    BYTE  oem_attr;
} AcpiHpetInfo;

typedef struct {
    BYTE  valid;
    BYTE  revision;
    DWORD length;
    DWORD firmware_ctrl;
    DWORD dsdt;
    BYTE  preferred_pm_profile;
    WORD  sci_int;
    DWORD smi_cmd;
    BYTE  acpi_enable;
    BYTE  acpi_disable;
    BYTE  s4bios_req;
    BYTE  pstate_cnt;
    DWORD pm1a_evt_blk;
    DWORD pm1b_evt_blk;
    DWORD pm1a_cnt_blk;
    DWORD pm1b_cnt_blk;
    DWORD pm2_cnt_blk;
    DWORD pm_tmr_blk;
    DWORD gpe0_blk;
    DWORD gpe1_blk;
    BYTE  pm1_evt_len;
    BYTE  pm1_cnt_len;
    BYTE  pm2_cnt_len;
    BYTE  pm_tmr_len;
    BYTE  gpe0_blk_len;
    BYTE  gpe1_blk_len;
    BYTE  gpe1_base;
    BYTE  cst_cnt;
    WORD  p_lvl2_lat;
    WORD  p_lvl3_lat;
    WORD  flush_size;
    WORD  flush_stride;
    BYTE  duty_offset;
    BYTE  duty_width;
    BYTE  day_alrm;
    BYTE  mon_alrm;
    BYTE  century;
    WORD  iapc_boot_arch;
    DWORD flags;
    QWORD x_firmware_ctrl;
    QWORD x_dsdt;
} AcpiFadtInfo;

/* ---- Static state (avoids 64 KiB wasm32 stack limit) ---- */

static BYTE             g_scratch[ACPI_SCRATCH_CAP];
static AcpiRsdpInfo     g_rsdp;
static AcpiSdtHdr       g_sdt_hdr;
static AcpiSdtHdr       g_dsdt_hdr;

static QWORD            g_sdt_entries[ACPI_MAX_SDT_ENTRIES];
static DWORD            g_sdt_entry_count;
static BYTE             g_sdt_is_xsdt;

static DWORD            g_madt_lapic_addr;
static DWORD            g_madt_flags;
static DWORD            g_madt_unknown_count;
static DWORD            g_madt_total_entries;

static AcpiMadtLapic    g_madt_lapics[ACPI_MAX_MADT_LAPIC];
static DWORD            g_madt_lapic_count;

static AcpiMadtIoapic   g_madt_ioapics[ACPI_MAX_MADT_IOAPIC];
static DWORD            g_madt_ioapic_count;

static AcpiMadtIso      g_madt_isos[ACPI_MAX_MADT_ISO];
static DWORD            g_madt_iso_count;

static AcpiMadtNmiSrc   g_madt_nmis[ACPI_MAX_MADT_NMI_SRC];
static DWORD            g_madt_nmi_count;

static AcpiMadtLapicNmi g_madt_lapic_nmis[ACPI_MAX_MADT_LAPIC_NMI];
static DWORD            g_madt_lapic_nmi_count;

static AcpiMadtLapicOvr g_madt_lapic_ovrs[ACPI_MAX_MADT_LAPIC_OVR];
static DWORD            g_madt_lapic_ovr_count;

static AcpiMadtX2apic   g_madt_x2apics[ACPI_MAX_MADT_X2APIC];
static DWORD            g_madt_x2apic_count;

static AcpiMcfgEntry    g_mcfg_entries[ACPI_MAX_MCFG_ENTRIES];
static DWORD            g_mcfg_count;

static AcpiHpetInfo     g_hpet;
static AcpiFadtInfo     g_fadt;

static const BYTE       g_rsdp_sig[8] = { 'R', 'S', 'D', ' ', 'P', 'T', 'R', ' ' };

/* ---- Module info & scratch buffer exports ---- */

WASM_EXPORT DWORD acpi_module_version(void) {
    return ACPI_MODULE_VERSION;
}

WASM_EXPORT BYTE *acpi_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD acpi_get_scratch_cap(void) {
    return ACPI_SCRATCH_CAP;
}

WASM_EXPORT void acpi_reset_state(void) {
    acpi_zero(&g_rsdp, (DWORD)sizeof(g_rsdp));
    acpi_zero(&g_sdt_hdr, (DWORD)sizeof(g_sdt_hdr));
    acpi_zero(&g_dsdt_hdr, (DWORD)sizeof(g_dsdt_hdr));
    g_sdt_entry_count = 0u;
    g_sdt_is_xsdt = 0u;
    g_madt_lapic_addr = 0u;
    g_madt_flags = 0u;
    g_madt_unknown_count = 0u;
    g_madt_total_entries = 0u;
    g_madt_lapic_count = 0u;
    g_madt_ioapic_count = 0u;
    g_madt_iso_count = 0u;
    g_madt_nmi_count = 0u;
    g_madt_lapic_nmi_count = 0u;
    g_madt_lapic_ovr_count = 0u;
    g_madt_x2apic_count = 0u;
    g_mcfg_count = 0u;
    acpi_zero(&g_hpet, (DWORD)sizeof(g_hpet));
    acpi_zero(&g_fadt, (DWORD)sizeof(g_fadt));
}

/* ---- Modulo-256 checksum compute, verify, and write ---- */

WASM_EXPORT BYTE acpi_checksum_sum(const BYTE *buf, DWORD len) {
    BYTE sum = 0u;
    DWORD i;
    if (!buf) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        sum = (BYTE)(sum + buf[i]);
    }
    return sum;
}

WASM_EXPORT BYTE acpi_checksum_compute(const BYTE *buf, DWORD len, DWORD checksum_offset) {
    BYTE sum = 0u;
    DWORD i;
    if (!buf || checksum_offset >= len) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        if (i == checksum_offset) {
            continue;
        }
        sum = (BYTE)(sum + buf[i]);
    }
    return (BYTE)(0u - sum);
}

WASM_EXPORT INT32 acpi_checksum_verify(const BYTE *buf, DWORD len) {
    if (!buf) {
        return ACPI_ERR_NULL;
    }
    if (len == 0u) {
        return ACPI_ERR_SIZE;
    }
    return (acpi_checksum_sum(buf, len) == 0u) ? ACPI_OK : ACPI_ERR_CHECKSUM;
}

WASM_EXPORT INT32 acpi_checksum_write(BYTE *buf, DWORD len, DWORD checksum_offset) {
    if (!buf) {
        return ACPI_ERR_NULL;
    }
    if (len == 0u || checksum_offset >= len) {
        return ACPI_ERR_SIZE;
    }
    buf[checksum_offset] = acpi_checksum_compute(buf, len, checksum_offset);
    return ACPI_OK;
}

/* ---- RSDP v1 (20 B) & v2+ (36 B) parser and builder ---- */

WASM_EXPORT INT32 acpi_rsdp_parse(const BYTE *buf, DWORD len) {
    acpi_zero(&g_rsdp, (DWORD)sizeof(g_rsdp));
    if (!buf) {
        return ACPI_ERR_NULL;
    }
    if (len < ACPI_RSDP_V1_SIZE) {
        return ACPI_ERR_SIZE;
    }
    if (!acpi_memeq(buf, g_rsdp_sig, 8u)) {
        return ACPI_ERR_SIGNATURE;
    }
    if (acpi_checksum_sum(buf, ACPI_RSDP_V1_SIZE) != 0u) {
        return ACPI_ERR_CHECKSUM;
    }

    g_rsdp.checksum = buf[8];
    acpi_copy(g_rsdp.oem_id, buf + 9, 6u);
    g_rsdp.revision = buf[15];
    g_rsdp.rsdt_addr = rd_le32(buf + 16);

    if (g_rsdp.revision >= 2u) {
        DWORD rsdp_len;
        if (len < ACPI_RSDP_V2_SIZE) {
            return ACPI_ERR_SIZE;
        }
        rsdp_len = rd_le32(buf + 20);
        if (rsdp_len < ACPI_RSDP_V2_SIZE || rsdp_len > len) {
            return ACPI_ERR_SIZE;
        }
        if (acpi_checksum_sum(buf, rsdp_len) != 0u) {
            return ACPI_ERR_EXT_CHECKSUM;
        }
        g_rsdp.length = rsdp_len;
        g_rsdp.xsdt_addr = rd_le64(buf + 24);
        g_rsdp.ext_checksum = buf[32];
    } else {
        g_rsdp.length = ACPI_RSDP_V1_SIZE;
        g_rsdp.xsdt_addr = 0u;
        g_rsdp.ext_checksum = 0u;
    }

    g_rsdp.valid = 1u;
    return ACPI_OK;
}

WASM_EXPORT INT32 acpi_rsdp_build_v1(
    BYTE *out,
    DWORD out_cap,
    const BYTE *oem_id,
    DWORD rsdt_addr
) {
    if (!out) {
        return ACPI_ERR_NULL;
    }
    if (out_cap < ACPI_RSDP_V1_SIZE) {
        return ACPI_ERR_CAPACITY;
    }
    acpi_zero(out, ACPI_RSDP_V1_SIZE);
    acpi_copy(out, g_rsdp_sig, 8u);
    if (oem_id) {
        acpi_copy(out + 9, oem_id, 6u);
    }
    out[15] = 0u; /* ACPI 1.0 revision */
    wr_le32(out + 16, rsdt_addr);
    out[8] = acpi_checksum_compute(out, ACPI_RSDP_V1_SIZE, 8u);
    return (INT32)ACPI_RSDP_V1_SIZE;
}

WASM_EXPORT INT32 acpi_rsdp_build_v2(
    BYTE *out,
    DWORD out_cap,
    BYTE revision,
    const BYTE *oem_id,
    DWORD rsdt_addr,
    DWORD xsdt_addr_lo,
    DWORD xsdt_addr_hi
) {
    QWORD xsdt_addr;
    if (!out) {
        return ACPI_ERR_NULL;
    }
    if (out_cap < ACPI_RSDP_V2_SIZE) {
        return ACPI_ERR_CAPACITY;
    }
    if (revision < 2u) {
        return ACPI_ERR_REVISION;
    }
    xsdt_addr = (QWORD)xsdt_addr_lo | ((QWORD)xsdt_addr_hi << 32);
    acpi_zero(out, ACPI_RSDP_V2_SIZE);
    acpi_copy(out, g_rsdp_sig, 8u);
    if (oem_id) {
        acpi_copy(out + 9, oem_id, 6u);
    }
    out[15] = revision;
    wr_le32(out + 16, rsdt_addr);
    out[8] = acpi_checksum_compute(out, ACPI_RSDP_V1_SIZE, 8u);
    wr_le32(out + 20, ACPI_RSDP_V2_SIZE);
    wr_le64(out + 24, xsdt_addr);
    out[32] = acpi_checksum_compute(out, ACPI_RSDP_V2_SIZE, 32u);
    return (INT32)ACPI_RSDP_V2_SIZE;
}

WASM_EXPORT BYTE  acpi_rsdp_valid(void)        { return g_rsdp.valid; }
WASM_EXPORT BYTE  acpi_rsdp_revision(void)     { return g_rsdp.revision; }
WASM_EXPORT BYTE  acpi_rsdp_checksum(void)     { return g_rsdp.checksum; }
WASM_EXPORT BYTE  acpi_rsdp_ext_checksum(void) { return g_rsdp.ext_checksum; }
WASM_EXPORT DWORD acpi_rsdp_rsdt_addr(void)    { return g_rsdp.rsdt_addr; }
WASM_EXPORT DWORD acpi_rsdp_length(void)       { return g_rsdp.length; }
WASM_EXPORT DWORD acpi_rsdp_xsdt_lo(void)      { return (DWORD)(g_rsdp.xsdt_addr & 0xFFFFFFFFu); }
WASM_EXPORT DWORD acpi_rsdp_xsdt_hi(void)      { return (DWORD)((g_rsdp.xsdt_addr >> 32) & 0xFFFFFFFFu); }
WASM_EXPORT BYTE  acpi_rsdp_oem_id_byte(DWORD idx) {
    return (idx < 6u) ? g_rsdp.oem_id[idx] : 0u;
}

/* ---- Standard 36-byte SDT header parser, writer, and DSDT/SSDT validator ---- */

INTERNAL INT32 acpi_sdt_parse_into(const BYTE *buf, DWORD len, DWORD expected_sig, AcpiSdtHdr *out) {
    DWORD tbl_len;
    DWORD sig;
    acpi_zero(out, (DWORD)sizeof(*out));
    if (!buf) {
        return ACPI_ERR_NULL;
    }
    if (len < ACPI_SDT_HDR_SIZE) {
        return ACPI_ERR_SIZE;
    }
    sig = rd_le32(buf);
    if (expected_sig != 0u && sig != expected_sig) {
        return ACPI_ERR_SIGNATURE;
    }
    tbl_len = rd_le32(buf + 4);
    if (tbl_len < ACPI_SDT_HDR_SIZE || tbl_len > len) {
        return ACPI_ERR_SIZE;
    }
    if (acpi_checksum_sum(buf, tbl_len) != 0u) {
        return ACPI_ERR_CHECKSUM;
    }

    out->signature = sig;
    out->length = tbl_len;
    out->revision = buf[8];
    out->checksum = buf[9];
    acpi_copy(out->oem_id, buf + 10, 6u);
    acpi_copy(out->oem_table_id, buf + 16, 8u);
    out->oem_revision = rd_le32(buf + 24);
    out->creator_id = rd_le32(buf + 28);
    out->creator_revision = rd_le32(buf + 32);
    out->valid = 1u;
    return ACPI_OK;
}

WASM_EXPORT INT32 acpi_sdt_parse(const BYTE *buf, DWORD len) {
    return acpi_sdt_parse_into(buf, len, 0u, &g_sdt_hdr);
}

WASM_EXPORT INT32 acpi_sdt_write_hdr(
    BYTE *out,
    DWORD out_cap,
    DWORD signature,
    DWORD total_len,
    BYTE revision,
    const BYTE *oem_id,
    const BYTE *oem_table_id,
    DWORD oem_revision,
    DWORD creator_id,
    DWORD creator_revision
) {
    if (!out) {
        return ACPI_ERR_NULL;
    }
    if (out_cap < ACPI_SDT_HDR_SIZE || total_len < ACPI_SDT_HDR_SIZE || total_len > out_cap) {
        return ACPI_ERR_SIZE;
    }
    wr_le32(out, signature);
    wr_le32(out + 4, total_len);
    out[8] = revision;
    out[9] = 0u;
    if (oem_id) {
        acpi_copy(out + 10, oem_id, 6u);
    } else {
        acpi_zero(out + 10, 6u);
    }
    if (oem_table_id) {
        acpi_copy(out + 16, oem_table_id, 8u);
    } else {
        acpi_zero(out + 16, 8u);
    }
    wr_le32(out + 24, oem_revision);
    wr_le32(out + 28, creator_id);
    wr_le32(out + 32, creator_revision);
    out[9] = acpi_checksum_compute(out, total_len, 9u);
    return (INT32)ACPI_SDT_HDR_SIZE;
}

WASM_EXPORT INT32 acpi_sdt_finalize(BYTE *buf, DWORD total_len) {
    if (!buf) {
        return ACPI_ERR_NULL;
    }
    if (total_len < ACPI_SDT_HDR_SIZE) {
        return ACPI_ERR_SIZE;
    }
    wr_le32(buf + 4, total_len);
    buf[9] = acpi_checksum_compute(buf, total_len, 9u);
    return ACPI_OK;
}

WASM_EXPORT INT32 acpi_dsdt_ssdt_parse(const BYTE *buf, DWORD len) {
    DWORD sig;
    if (!buf) {
        return ACPI_ERR_NULL;
    }
    if (len < ACPI_SDT_HDR_SIZE) {
        return ACPI_ERR_SIZE;
    }
    sig = rd_le32(buf);
    if (sig != ACPI_SIG_DSDT && sig != ACPI_SIG_SSDT) {
        return ACPI_ERR_SIGNATURE;
    }
    return acpi_sdt_parse_into(buf, len, sig, &g_dsdt_hdr);
}

WASM_EXPORT BYTE  acpi_sdt_valid(void)        { return g_sdt_hdr.valid; }
WASM_EXPORT DWORD acpi_sdt_signature(void)    { return g_sdt_hdr.signature; }
WASM_EXPORT DWORD acpi_sdt_length(void)       { return g_sdt_hdr.length; }
WASM_EXPORT BYTE  acpi_sdt_revision(void)     { return g_sdt_hdr.revision; }
WASM_EXPORT BYTE  acpi_sdt_checksum(void)     { return g_sdt_hdr.checksum; }
WASM_EXPORT DWORD acpi_sdt_oem_rev(void)      { return g_sdt_hdr.oem_revision; }
WASM_EXPORT DWORD acpi_sdt_creator_id(void)   { return g_sdt_hdr.creator_id; }
WASM_EXPORT DWORD acpi_sdt_creator_rev(void)  { return g_sdt_hdr.creator_revision; }
WASM_EXPORT BYTE  acpi_sdt_oem_id_byte(DWORD idx) {
    return (idx < 6u) ? g_sdt_hdr.oem_id[idx] : 0u;
}
WASM_EXPORT BYTE  acpi_sdt_oem_table_id_byte(DWORD idx) {
    return (idx < 8u) ? g_sdt_hdr.oem_table_id[idx] : 0u;
}

WASM_EXPORT BYTE  acpi_dsdt_valid(void)       { return g_dsdt_hdr.valid; }
WASM_EXPORT DWORD acpi_dsdt_signature(void)   { return g_dsdt_hdr.signature; }
WASM_EXPORT DWORD acpi_dsdt_length(void)      { return g_dsdt_hdr.length; }
WASM_EXPORT BYTE  acpi_dsdt_revision(void)    { return g_dsdt_hdr.revision; }
WASM_EXPORT DWORD acpi_dsdt_aml_size(void) {
    return (g_dsdt_hdr.valid && g_dsdt_hdr.length >= ACPI_SDT_HDR_SIZE)
        ? (g_dsdt_hdr.length - ACPI_SDT_HDR_SIZE)
        : 0u;
}

/* ---- RSDT / XSDT entry walker and builder ---- */

WASM_EXPORT INT32 acpi_rsdt_walk(const BYTE *buf, DWORD len) {
    INT32 rc;
    DWORD payload;
    DWORD count;
    DWORD i;
    g_sdt_entry_count = 0u;
    g_sdt_is_xsdt = 0u;
    rc = acpi_sdt_parse_into(buf, len, ACPI_SIG_RSDT, &g_sdt_hdr);
    if (rc != ACPI_OK) {
        return rc;
    }
    payload = g_sdt_hdr.length - ACPI_SDT_HDR_SIZE;
    if ((payload & 3u) != 0u) {
        return ACPI_ERR_SIZE;
    }
    count = payload >> 2;
    if (count > ACPI_MAX_SDT_ENTRIES) {
        count = ACPI_MAX_SDT_ENTRIES;
    }
    for (i = 0u; i < count; i++) {
        g_sdt_entries[i] = (QWORD)rd_le32(buf + ACPI_SDT_HDR_SIZE + (i << 2));
    }
    g_sdt_entry_count = count;
    return (INT32)count;
}

WASM_EXPORT INT32 acpi_xsdt_walk(const BYTE *buf, DWORD len) {
    INT32 rc;
    DWORD payload;
    DWORD count;
    DWORD i;
    g_sdt_entry_count = 0u;
    g_sdt_is_xsdt = 1u;
    rc = acpi_sdt_parse_into(buf, len, ACPI_SIG_XSDT, &g_sdt_hdr);
    if (rc != ACPI_OK) {
        return rc;
    }
    payload = g_sdt_hdr.length - ACPI_SDT_HDR_SIZE;
    if ((payload & 7u) != 0u) {
        return ACPI_ERR_SIZE;
    }
    count = payload >> 3;
    if (count > ACPI_MAX_SDT_ENTRIES) {
        count = ACPI_MAX_SDT_ENTRIES;
    }
    for (i = 0u; i < count; i++) {
        g_sdt_entries[i] = rd_le64(buf + ACPI_SDT_HDR_SIZE + (i << 3));
    }
    g_sdt_entry_count = count;
    return (INT32)count;
}

WASM_EXPORT DWORD acpi_sdt_entry_count(void) { return g_sdt_entry_count; }
WASM_EXPORT BYTE  acpi_sdt_is_xsdt(void)     { return g_sdt_is_xsdt; }
WASM_EXPORT DWORD acpi_sdt_entry_lo(DWORD idx) {
    return (idx < g_sdt_entry_count) ? (DWORD)(g_sdt_entries[idx] & 0xFFFFFFFFu) : 0u;
}
WASM_EXPORT DWORD acpi_sdt_entry_hi(DWORD idx) {
    return (idx < g_sdt_entry_count) ? (DWORD)((g_sdt_entries[idx] >> 32) & 0xFFFFFFFFu) : 0u;
}

WASM_EXPORT INT32 acpi_rsdt_build(
    BYTE *out,
    DWORD out_cap,
    const BYTE *oem_id,
    const BYTE *oem_table_id,
    const DWORD *addrs,
    DWORD count
) {
    DWORD total;
    DWORD i;
    if (!out || (count > 0u && !addrs)) {
        return ACPI_ERR_NULL;
    }
    if (count > ACPI_MAX_SDT_ENTRIES) {
        return ACPI_ERR_CAPACITY;
    }
    total = ACPI_SDT_HDR_SIZE + (count << 2);
    if (total > out_cap) {
        return ACPI_ERR_CAPACITY;
    }
    for (i = 0u; i < count; i++) {
        wr_le32(out + ACPI_SDT_HDR_SIZE + (i << 2), addrs[i]);
    }
    acpi_sdt_write_hdr(
        out, out_cap, ACPI_SIG_RSDT, total, 1u,
        oem_id, oem_table_id, 1u, 0x45424956u /* "VIBE" */, 1u
    );
    return (INT32)total;
}

WASM_EXPORT INT32 acpi_xsdt_build(
    BYTE *out,
    DWORD out_cap,
    const BYTE *oem_id,
    const BYTE *oem_table_id,
    const DWORD *addrs_lo,
    const DWORD *addrs_hi,
    DWORD count
) {
    DWORD total;
    DWORD i;
    if (!out || (count > 0u && (!addrs_lo || !addrs_hi))) {
        return ACPI_ERR_NULL;
    }
    if (count > ACPI_MAX_SDT_ENTRIES) {
        return ACPI_ERR_CAPACITY;
    }
    total = ACPI_SDT_HDR_SIZE + (count << 3);
    if (total > out_cap) {
        return ACPI_ERR_CAPACITY;
    }
    for (i = 0u; i < count; i++) {
        QWORD addr = (QWORD)addrs_lo[i] | ((QWORD)addrs_hi[i] << 32);
        wr_le64(out + ACPI_SDT_HDR_SIZE + (i << 3), addr);
    }
    acpi_sdt_write_hdr(
        out, out_cap, ACPI_SIG_XSDT, total, 1u,
        oem_id, oem_table_id, 1u, 0x45424956u /* "VIBE" */, 1u
    );
    return (INT32)total;
}

/* ---- MADT / APIC subtable walker and builder ---- */

WASM_EXPORT INT32 acpi_madt_walk(const BYTE *buf, DWORD len) {
    INT32 rc;
    DWORD tbl_len;
    DWORD off;

    g_madt_lapic_addr = 0u;
    g_madt_flags = 0u;
    g_madt_unknown_count = 0u;
    g_madt_total_entries = 0u;
    g_madt_lapic_count = 0u;
    g_madt_ioapic_count = 0u;
    g_madt_iso_count = 0u;
    g_madt_nmi_count = 0u;
    g_madt_lapic_nmi_count = 0u;
    g_madt_lapic_ovr_count = 0u;
    g_madt_x2apic_count = 0u;

    rc = acpi_sdt_parse_into(buf, len, ACPI_SIG_MADT, &g_sdt_hdr);
    if (rc != ACPI_OK) {
        return rc;
    }
    tbl_len = g_sdt_hdr.length;
    if (tbl_len < ACPI_MADT_HDR_SIZE) {
        return ACPI_ERR_SIZE;
    }

    g_madt_lapic_addr = rd_le32(buf + 36);
    g_madt_flags = rd_le32(buf + 40);

    off = ACPI_MADT_HDR_SIZE;
    while (off < tbl_len) {
        BYTE st_type;
        BYTE st_len;
        const BYTE *st;

        if (tbl_len - off < 2u) {
            return ACPI_ERR_SUBTABLE_LEN;
        }
        st = buf + off;
        st_type = st[0];
        st_len = st[1];
        if (st_len < 2u || (DWORD)st_len > (tbl_len - off)) {
            return ACPI_ERR_SUBTABLE_LEN;
        }

        switch (st_type) {
            case ACPI_MADT_TYPE_LAPIC:
                if (st_len < ACPI_MADT_LEN_LAPIC) {
                    return ACPI_ERR_SUBTABLE_LEN;
                }
                if (g_madt_lapic_count < ACPI_MAX_MADT_LAPIC) {
                    AcpiMadtLapic *e = &g_madt_lapics[g_madt_lapic_count++];
                    e->apic_proc_uid = st[2];
                    e->apic_id = st[3];
                    e->flags = rd_le32(st + 4);
                }
                break;

            case ACPI_MADT_TYPE_IOAPIC:
                if (st_len < ACPI_MADT_LEN_IOAPIC) {
                    return ACPI_ERR_SUBTABLE_LEN;
                }
                if (g_madt_ioapic_count < ACPI_MAX_MADT_IOAPIC) {
                    AcpiMadtIoapic *e = &g_madt_ioapics[g_madt_ioapic_count++];
                    e->ioapic_id = st[2];
                    e->reserved = st[3];
                    e->ioapic_addr = rd_le32(st + 4);
                    e->gsi_base = rd_le32(st + 8);
                }
                break;

            case ACPI_MADT_TYPE_ISO:
                if (st_len < ACPI_MADT_LEN_ISO) {
                    return ACPI_ERR_SUBTABLE_LEN;
                }
                if (g_madt_iso_count < ACPI_MAX_MADT_ISO) {
                    AcpiMadtIso *e = &g_madt_isos[g_madt_iso_count++];
                    e->bus = st[2];
                    e->source_irq = st[3];
                    e->gsi = rd_le32(st + 4);
                    e->flags = rd_le16(st + 8);
                }
                break;

            case ACPI_MADT_TYPE_NMI_SRC:
                if (st_len < ACPI_MADT_LEN_NMI_SRC) {
                    return ACPI_ERR_SUBTABLE_LEN;
                }
                if (g_madt_nmi_count < ACPI_MAX_MADT_NMI_SRC) {
                    AcpiMadtNmiSrc *e = &g_madt_nmis[g_madt_nmi_count++];
                    e->flags = rd_le16(st + 2);
                    e->gsi = rd_le32(st + 4);
                }
                break;

            case ACPI_MADT_TYPE_LAPIC_NMI:
                if (st_len < ACPI_MADT_LEN_LAPIC_NMI) {
                    return ACPI_ERR_SUBTABLE_LEN;
                }
                if (g_madt_lapic_nmi_count < ACPI_MAX_MADT_LAPIC_NMI) {
                    AcpiMadtLapicNmi *e = &g_madt_lapic_nmis[g_madt_lapic_nmi_count++];
                    e->apic_proc_uid = st[2];
                    e->flags = rd_le16(st + 3);
                    e->lint = st[5];
                }
                break;

            case ACPI_MADT_TYPE_LAPIC_OVR:
                if (st_len < ACPI_MADT_LEN_LAPIC_OVR) {
                    return ACPI_ERR_SUBTABLE_LEN;
                }
                if (g_madt_lapic_ovr_count < ACPI_MAX_MADT_LAPIC_OVR) {
                    AcpiMadtLapicOvr *e = &g_madt_lapic_ovrs[g_madt_lapic_ovr_count++];
                    e->local_apic_addr = rd_le64(st + 4);
                }
                break;

            case ACPI_MADT_TYPE_X2APIC:
                if (st_len < ACPI_MADT_LEN_X2APIC) {
                    return ACPI_ERR_SUBTABLE_LEN;
                }
                if (g_madt_x2apic_count < ACPI_MAX_MADT_X2APIC) {
                    AcpiMadtX2apic *e = &g_madt_x2apics[g_madt_x2apic_count++];
                    e->x2apic_id = rd_le32(st + 4);
                    e->flags = rd_le32(st + 8);
                    e->acpi_proc_uid = rd_le32(st + 12);
                }
                break;

            default:
                g_madt_unknown_count++;
                break;
        }

        g_madt_total_entries++;
        off += (DWORD)st_len;
    }

    return (INT32)g_madt_total_entries;
}

/* MADT getters */
WASM_EXPORT DWORD acpi_madt_lapic_addr(void)      { return g_madt_lapic_addr; }
WASM_EXPORT DWORD acpi_madt_flags(void)           { return g_madt_flags; }
WASM_EXPORT DWORD acpi_madt_total_count(void)     { return g_madt_total_entries; }
WASM_EXPORT DWORD acpi_madt_unknown_count(void)   { return g_madt_unknown_count; }
WASM_EXPORT DWORD acpi_madt_lapic_count(void)     { return g_madt_lapic_count; }
WASM_EXPORT DWORD acpi_madt_ioapic_count(void)    { return g_madt_ioapic_count; }
WASM_EXPORT DWORD acpi_madt_iso_count(void)       { return g_madt_iso_count; }
WASM_EXPORT DWORD acpi_madt_nmi_count(void)       { return g_madt_nmi_count; }
WASM_EXPORT DWORD acpi_madt_lapic_nmi_count(void) { return g_madt_lapic_nmi_count; }
WASM_EXPORT DWORD acpi_madt_lapic_ovr_count(void) { return g_madt_lapic_ovr_count; }
WASM_EXPORT DWORD acpi_madt_x2apic_count(void)    { return g_madt_x2apic_count; }

WASM_EXPORT BYTE  acpi_madt_lapic_uid(DWORD idx)   { return (idx < g_madt_lapic_count) ? g_madt_lapics[idx].apic_proc_uid : 0u; }
WASM_EXPORT BYTE  acpi_madt_lapic_id(DWORD idx)    { return (idx < g_madt_lapic_count) ? g_madt_lapics[idx].apic_id : 0u; }
WASM_EXPORT DWORD acpi_madt_lapic_flags(DWORD idx) { return (idx < g_madt_lapic_count) ? g_madt_lapics[idx].flags : 0u; }

WASM_EXPORT BYTE  acpi_madt_ioapic_id(DWORD idx)       { return (idx < g_madt_ioapic_count) ? g_madt_ioapics[idx].ioapic_id : 0u; }
WASM_EXPORT DWORD acpi_madt_ioapic_addr(DWORD idx)     { return (idx < g_madt_ioapic_count) ? g_madt_ioapics[idx].ioapic_addr : 0u; }
WASM_EXPORT DWORD acpi_madt_ioapic_gsi_base(DWORD idx) { return (idx < g_madt_ioapic_count) ? g_madt_ioapics[idx].gsi_base : 0u; }

WASM_EXPORT BYTE  acpi_madt_iso_bus(DWORD idx)   { return (idx < g_madt_iso_count) ? g_madt_isos[idx].bus : 0u; }
WASM_EXPORT BYTE  acpi_madt_iso_irq(DWORD idx)   { return (idx < g_madt_iso_count) ? g_madt_isos[idx].source_irq : 0u; }
WASM_EXPORT DWORD acpi_madt_iso_gsi(DWORD idx)   { return (idx < g_madt_iso_count) ? g_madt_isos[idx].gsi : 0u; }
WASM_EXPORT WORD  acpi_madt_iso_flags(DWORD idx) { return (idx < g_madt_iso_count) ? g_madt_isos[idx].flags : 0u; }

WASM_EXPORT WORD  acpi_madt_nmi_flags(DWORD idx) { return (idx < g_madt_nmi_count) ? g_madt_nmis[idx].flags : 0u; }
WASM_EXPORT DWORD acpi_madt_nmi_gsi(DWORD idx)   { return (idx < g_madt_nmi_count) ? g_madt_nmis[idx].gsi : 0u; }

WASM_EXPORT BYTE  acpi_madt_lapic_nmi_uid(DWORD idx)   { return (idx < g_madt_lapic_nmi_count) ? g_madt_lapic_nmis[idx].apic_proc_uid : 0u; }
WASM_EXPORT WORD  acpi_madt_lapic_nmi_flags(DWORD idx) { return (idx < g_madt_lapic_nmi_count) ? g_madt_lapic_nmis[idx].flags : 0u; }
WASM_EXPORT BYTE  acpi_madt_lapic_nmi_lint(DWORD idx)  { return (idx < g_madt_lapic_nmi_count) ? g_madt_lapic_nmis[idx].lint : 0u; }

WASM_EXPORT DWORD acpi_madt_lapic_ovr_lo(DWORD idx) {
    return (idx < g_madt_lapic_ovr_count) ? (DWORD)(g_madt_lapic_ovrs[idx].local_apic_addr & 0xFFFFFFFFu) : 0u;
}
WASM_EXPORT DWORD acpi_madt_lapic_ovr_hi(DWORD idx) {
    return (idx < g_madt_lapic_ovr_count) ? (DWORD)((g_madt_lapic_ovrs[idx].local_apic_addr >> 32) & 0xFFFFFFFFu) : 0u;
}

WASM_EXPORT DWORD acpi_madt_x2apic_id(DWORD idx)    { return (idx < g_madt_x2apic_count) ? g_madt_x2apics[idx].x2apic_id : 0u; }
WASM_EXPORT DWORD acpi_madt_x2apic_flags(DWORD idx) { return (idx < g_madt_x2apic_count) ? g_madt_x2apics[idx].flags : 0u; }
WASM_EXPORT DWORD acpi_madt_x2apic_uid(DWORD idx)   { return (idx < g_madt_x2apic_count) ? g_madt_x2apics[idx].acpi_proc_uid : 0u; }

/* MADT builder helpers */
WASM_EXPORT INT32 acpi_madt_begin(
    BYTE *out,
    DWORD out_cap,
    DWORD local_apic_addr,
    DWORD flags,
    const BYTE *oem_id,
    const BYTE *oem_table_id
) {
    if (!out) {
        return ACPI_ERR_NULL;
    }
    if (out_cap < ACPI_MADT_HDR_SIZE) {
        return ACPI_ERR_CAPACITY;
    }
    acpi_zero(out, ACPI_MADT_HDR_SIZE);
    wr_le32(out + 36, local_apic_addr);
    wr_le32(out + 40, flags);
    acpi_sdt_write_hdr(
        out, out_cap, ACPI_SIG_MADT, ACPI_MADT_HDR_SIZE, 5u,
        oem_id, oem_table_id, 1u, 0x45424956u /* "VIBE" */, 1u
    );
    return (INT32)ACPI_MADT_HDR_SIZE;
}

WASM_EXPORT INT32 acpi_madt_add_lapic(
    BYTE *out, DWORD cur_len, DWORD out_cap,
    BYTE proc_uid, BYTE apic_id, DWORD flags
) {
    BYTE *st;
    if (!out) return ACPI_ERR_NULL;
    if (cur_len < ACPI_MADT_HDR_SIZE || out_cap < cur_len || (out_cap - cur_len) < ACPI_MADT_LEN_LAPIC) {
        return ACPI_ERR_CAPACITY;
    }
    st = out + cur_len;
    st[0] = ACPI_MADT_TYPE_LAPIC;
    st[1] = ACPI_MADT_LEN_LAPIC;
    st[2] = proc_uid;
    st[3] = apic_id;
    wr_le32(st + 4, flags);
    return (INT32)(cur_len + ACPI_MADT_LEN_LAPIC);
}

WASM_EXPORT INT32 acpi_madt_add_ioapic(
    BYTE *out, DWORD cur_len, DWORD out_cap,
    BYTE ioapic_id, DWORD ioapic_addr, DWORD gsi_base
) {
    BYTE *st;
    if (!out) return ACPI_ERR_NULL;
    if (cur_len < ACPI_MADT_HDR_SIZE || out_cap < cur_len || (out_cap - cur_len) < ACPI_MADT_LEN_IOAPIC) {
        return ACPI_ERR_CAPACITY;
    }
    st = out + cur_len;
    st[0] = ACPI_MADT_TYPE_IOAPIC;
    st[1] = ACPI_MADT_LEN_IOAPIC;
    st[2] = ioapic_id;
    st[3] = 0u;
    wr_le32(st + 4, ioapic_addr);
    wr_le32(st + 8, gsi_base);
    return (INT32)(cur_len + ACPI_MADT_LEN_IOAPIC);
}

WASM_EXPORT INT32 acpi_madt_add_iso(
    BYTE *out, DWORD cur_len, DWORD out_cap,
    BYTE bus, BYTE irq, DWORD gsi, WORD flags
) {
    BYTE *st;
    if (!out) return ACPI_ERR_NULL;
    if (cur_len < ACPI_MADT_HDR_SIZE || out_cap < cur_len || (out_cap - cur_len) < ACPI_MADT_LEN_ISO) {
        return ACPI_ERR_CAPACITY;
    }
    st = out + cur_len;
    st[0] = ACPI_MADT_TYPE_ISO;
    st[1] = ACPI_MADT_LEN_ISO;
    st[2] = bus;
    st[3] = irq;
    wr_le32(st + 4, gsi);
    wr_le16(st + 8, flags);
    return (INT32)(cur_len + ACPI_MADT_LEN_ISO);
}

WASM_EXPORT INT32 acpi_madt_add_nmi_src(
    BYTE *out, DWORD cur_len, DWORD out_cap,
    WORD flags, DWORD gsi
) {
    BYTE *st;
    if (!out) return ACPI_ERR_NULL;
    if (cur_len < ACPI_MADT_HDR_SIZE || out_cap < cur_len || (out_cap - cur_len) < ACPI_MADT_LEN_NMI_SRC) {
        return ACPI_ERR_CAPACITY;
    }
    st = out + cur_len;
    st[0] = ACPI_MADT_TYPE_NMI_SRC;
    st[1] = ACPI_MADT_LEN_NMI_SRC;
    wr_le16(st + 2, flags);
    wr_le32(st + 4, gsi);
    return (INT32)(cur_len + ACPI_MADT_LEN_NMI_SRC);
}

WASM_EXPORT INT32 acpi_madt_add_lapic_nmi(
    BYTE *out, DWORD cur_len, DWORD out_cap,
    BYTE proc_uid, WORD flags, BYTE lint
) {
    BYTE *st;
    if (!out) return ACPI_ERR_NULL;
    if (cur_len < ACPI_MADT_HDR_SIZE || out_cap < cur_len || (out_cap - cur_len) < ACPI_MADT_LEN_LAPIC_NMI) {
        return ACPI_ERR_CAPACITY;
    }
    st = out + cur_len;
    st[0] = ACPI_MADT_TYPE_LAPIC_NMI;
    st[1] = ACPI_MADT_LEN_LAPIC_NMI;
    st[2] = proc_uid;
    wr_le16(st + 3, flags);
    st[5] = lint;
    return (INT32)(cur_len + ACPI_MADT_LEN_LAPIC_NMI);
}

WASM_EXPORT INT32 acpi_madt_add_lapic_ovr(
    BYTE *out, DWORD cur_len, DWORD out_cap,
    DWORD addr_lo, DWORD addr_hi
) {
    BYTE *st;
    if (!out) return ACPI_ERR_NULL;
    if (cur_len < ACPI_MADT_HDR_SIZE || out_cap < cur_len || (out_cap - cur_len) < ACPI_MADT_LEN_LAPIC_OVR) {
        return ACPI_ERR_CAPACITY;
    }
    st = out + cur_len;
    st[0] = ACPI_MADT_TYPE_LAPIC_OVR;
    st[1] = ACPI_MADT_LEN_LAPIC_OVR;
    wr_le16(st + 2, 0u);
    wr_le64(st + 4, (QWORD)addr_lo | ((QWORD)addr_hi << 32));
    return (INT32)(cur_len + ACPI_MADT_LEN_LAPIC_OVR);
}

WASM_EXPORT INT32 acpi_madt_add_x2apic(
    BYTE *out, DWORD cur_len, DWORD out_cap,
    DWORD x2apic_id, DWORD flags, DWORD acpi_proc_uid
) {
    BYTE *st;
    if (!out) return ACPI_ERR_NULL;
    if (cur_len < ACPI_MADT_HDR_SIZE || out_cap < cur_len || (out_cap - cur_len) < ACPI_MADT_LEN_X2APIC) {
        return ACPI_ERR_CAPACITY;
    }
    st = out + cur_len;
    st[0] = ACPI_MADT_TYPE_X2APIC;
    st[1] = ACPI_MADT_LEN_X2APIC;
    wr_le16(st + 2, 0u);
    wr_le32(st + 4, x2apic_id);
    wr_le32(st + 8, flags);
    wr_le32(st + 12, acpi_proc_uid);
    return (INT32)(cur_len + ACPI_MADT_LEN_X2APIC);
}

/* ---- MCFG PCIe ECAM allocation table walker and builder ---- */

WASM_EXPORT INT32 acpi_mcfg_walk(const BYTE *buf, DWORD len) {
    INT32 rc;
    DWORD payload;
    DWORD count;
    DWORD i;
    g_mcfg_count = 0u;
    rc = acpi_sdt_parse_into(buf, len, ACPI_SIG_MCFG, &g_sdt_hdr);
    if (rc != ACPI_OK) {
        return rc;
    }
    if (g_sdt_hdr.length < ACPI_MCFG_HDR_SIZE) {
        return ACPI_ERR_SIZE;
    }
    payload = g_sdt_hdr.length - ACPI_MCFG_HDR_SIZE;
    if ((payload % ACPI_MCFG_ENTRY_SIZE) != 0u) {
        return ACPI_ERR_SIZE;
    }
    count = payload / ACPI_MCFG_ENTRY_SIZE;
    if (count > ACPI_MAX_MCFG_ENTRIES) {
        count = ACPI_MAX_MCFG_ENTRIES;
    }
    for (i = 0u; i < count; i++) {
        const BYTE *e = buf + ACPI_MCFG_HDR_SIZE + (i * ACPI_MCFG_ENTRY_SIZE);
        g_mcfg_entries[i].base_addr = rd_le64(e);
        g_mcfg_entries[i].segment_group = rd_le16(e + 8);
        g_mcfg_entries[i].start_bus = e[10];
        g_mcfg_entries[i].end_bus = e[11];
    }
    g_mcfg_count = count;
    return (INT32)count;
}

WASM_EXPORT DWORD acpi_mcfg_count(void) { return g_mcfg_count; }
WASM_EXPORT DWORD acpi_mcfg_base_lo(DWORD idx) {
    return (idx < g_mcfg_count) ? (DWORD)(g_mcfg_entries[idx].base_addr & 0xFFFFFFFFu) : 0u;
}
WASM_EXPORT DWORD acpi_mcfg_base_hi(DWORD idx) {
    return (idx < g_mcfg_count) ? (DWORD)((g_mcfg_entries[idx].base_addr >> 32) & 0xFFFFFFFFu) : 0u;
}
WASM_EXPORT WORD  acpi_mcfg_segment(DWORD idx) {
    return (idx < g_mcfg_count) ? g_mcfg_entries[idx].segment_group : 0u;
}
WASM_EXPORT BYTE  acpi_mcfg_start_bus(DWORD idx) {
    return (idx < g_mcfg_count) ? g_mcfg_entries[idx].start_bus : 0u;
}
WASM_EXPORT BYTE  acpi_mcfg_end_bus(DWORD idx) {
    return (idx < g_mcfg_count) ? g_mcfg_entries[idx].end_bus : 0u;
}

WASM_EXPORT INT32 acpi_mcfg_begin(
    BYTE *out, DWORD out_cap, const BYTE *oem_id, const BYTE *oem_table_id
) {
    if (!out) return ACPI_ERR_NULL;
    if (out_cap < ACPI_MCFG_HDR_SIZE) return ACPI_ERR_CAPACITY;
    acpi_zero(out, ACPI_MCFG_HDR_SIZE);
    acpi_sdt_write_hdr(
        out, out_cap, ACPI_SIG_MCFG, ACPI_MCFG_HDR_SIZE, 1u,
        oem_id, oem_table_id, 1u, 0x45424956u /* "VIBE" */, 1u
    );
    return (INT32)ACPI_MCFG_HDR_SIZE;
}

WASM_EXPORT INT32 acpi_mcfg_add_entry(
    BYTE *out, DWORD cur_len, DWORD out_cap,
    DWORD base_lo, DWORD base_hi, WORD segment_group, BYTE start_bus, BYTE end_bus
) {
    BYTE *e;
    if (!out) return ACPI_ERR_NULL;
    if (cur_len < ACPI_MCFG_HDR_SIZE || out_cap < cur_len || (out_cap - cur_len) < ACPI_MCFG_ENTRY_SIZE) {
        return ACPI_ERR_CAPACITY;
    }
    e = out + cur_len;
    wr_le64(e, (QWORD)base_lo | ((QWORD)base_hi << 32));
    wr_le16(e + 8, segment_group);
    e[10] = start_bus;
    e[11] = end_bus;
    wr_le32(e + 12, 0u);
    return (INT32)(cur_len + ACPI_MCFG_ENTRY_SIZE);
}

/* ---- HPET header parser and builder ---- */

WASM_EXPORT INT32 acpi_hpet_parse(const BYTE *buf, DWORD len) {
    INT32 rc;
    DWORD id;
    acpi_zero(&g_hpet, (DWORD)sizeof(g_hpet));
    rc = acpi_sdt_parse_into(buf, len, ACPI_SIG_HPET, &g_sdt_hdr);
    if (rc != ACPI_OK) {
        return rc;
    }
    if (g_sdt_hdr.length < ACPI_HPET_MIN_SIZE) {
        return ACPI_ERR_SIZE;
    }
    id = rd_le32(buf + 36);
    g_hpet.event_timer_block_id = id;
    g_hpet.hw_rev_id = (BYTE)(id & 0xFFu);
    g_hpet.comparator_count = (BYTE)(((id >> 8) & 0x1Fu) + 1u);
    g_hpet.count_size_cap = (BYTE)((id >> 13) & 1u);
    g_hpet.legacy_replacement = (BYTE)((id >> 15) & 1u);
    g_hpet.pci_vendor_id = (WORD)((id >> 16) & 0xFFFFu);

    g_hpet.addr_space_id = buf[40];
    g_hpet.reg_bit_width = buf[41];
    g_hpet.reg_bit_offset = buf[42];
    g_hpet.access_size = buf[43];
    g_hpet.address = rd_le64(buf + 44);

    g_hpet.hpet_number = buf[52];
    g_hpet.min_clock_tick = rd_le16(buf + 53);
    g_hpet.page_protection = (BYTE)(buf[55] & 0x0Fu);
    g_hpet.oem_attr = (BYTE)((buf[55] >> 4) & 0x0Fu);
    g_hpet.valid = 1u;
    return ACPI_OK;
}

WASM_EXPORT INT32 acpi_hpet_build(
    BYTE *out, DWORD out_cap,
    DWORD event_timer_block_id,
    BYTE addr_space_id, BYTE reg_bit_width, BYTE reg_bit_offset, BYTE access_size,
    DWORD addr_lo, DWORD addr_hi,
    BYTE hpet_number, WORD min_clock_tick, BYTE page_prot_oem,
    const BYTE *oem_id, const BYTE *oem_table_id
) {
    if (!out) return ACPI_ERR_NULL;
    if (out_cap < ACPI_HPET_MIN_SIZE) return ACPI_ERR_CAPACITY;
    acpi_zero(out, ACPI_HPET_MIN_SIZE);
    wr_le32(out + 36, event_timer_block_id);
    out[40] = addr_space_id;
    out[41] = reg_bit_width;
    out[42] = reg_bit_offset;
    out[43] = access_size;
    wr_le64(out + 44, (QWORD)addr_lo | ((QWORD)addr_hi << 32));
    out[52] = hpet_number;
    wr_le16(out + 53, min_clock_tick);
    out[55] = page_prot_oem;
    acpi_sdt_write_hdr(
        out, out_cap, ACPI_SIG_HPET, ACPI_HPET_MIN_SIZE, 1u,
        oem_id, oem_table_id, 1u, 0x45424956u /* "VIBE" */, 1u
    );
    return (INT32)ACPI_HPET_MIN_SIZE;
}

WASM_EXPORT BYTE  acpi_hpet_valid(void)              { return g_hpet.valid; }
WASM_EXPORT DWORD acpi_hpet_block_id(void)           { return g_hpet.event_timer_block_id; }
WASM_EXPORT BYTE  acpi_hpet_hw_rev(void)             { return g_hpet.hw_rev_id; }
WASM_EXPORT BYTE  acpi_hpet_comparator_count(void)   { return g_hpet.comparator_count; }
WASM_EXPORT BYTE  acpi_hpet_count_size_cap(void)     { return g_hpet.count_size_cap; }
WASM_EXPORT BYTE  acpi_hpet_legacy_replacement(void) { return g_hpet.legacy_replacement; }
WASM_EXPORT WORD  acpi_hpet_pci_vendor_id(void)      { return g_hpet.pci_vendor_id; }
WASM_EXPORT BYTE  acpi_hpet_addr_space_id(void)      { return g_hpet.addr_space_id; }
WASM_EXPORT BYTE  acpi_hpet_reg_bit_width(void)      { return g_hpet.reg_bit_width; }
WASM_EXPORT BYTE  acpi_hpet_reg_bit_offset(void)     { return g_hpet.reg_bit_offset; }
WASM_EXPORT BYTE  acpi_hpet_access_size(void)        { return g_hpet.access_size; }
WASM_EXPORT DWORD acpi_hpet_addr_lo(void)            { return (DWORD)(g_hpet.address & 0xFFFFFFFFu); }
WASM_EXPORT DWORD acpi_hpet_addr_hi(void)            { return (DWORD)((g_hpet.address >> 32) & 0xFFFFFFFFu); }
WASM_EXPORT BYTE  acpi_hpet_number(void)             { return g_hpet.hpet_number; }
WASM_EXPORT WORD  acpi_hpet_min_clock_tick(void)     { return g_hpet.min_clock_tick; }
WASM_EXPORT BYTE  acpi_hpet_page_protection(void)    { return g_hpet.page_protection; }
WASM_EXPORT BYTE  acpi_hpet_oem_attr(void)           { return g_hpet.oem_attr; }

/* ---- FADT (FACP) basic field extractor and builder ---- */

WASM_EXPORT INT32 acpi_fadt_parse(const BYTE *buf, DWORD len) {
    INT32 rc;
    DWORD tbl_len;
    acpi_zero(&g_fadt, (DWORD)sizeof(g_fadt));
    rc = acpi_sdt_parse_into(buf, len, ACPI_SIG_FADT, &g_sdt_hdr);
    if (rc != ACPI_OK) {
        return rc;
    }
    tbl_len = g_sdt_hdr.length;
    if (tbl_len < ACPI_FADT_V1_SIZE) {
        return ACPI_ERR_SIZE;
    }

    g_fadt.revision = g_sdt_hdr.revision;
    g_fadt.length = tbl_len;
    g_fadt.firmware_ctrl = rd_le32(buf + 36);
    g_fadt.dsdt = rd_le32(buf + 40);
    g_fadt.preferred_pm_profile = buf[45];
    g_fadt.sci_int = rd_le16(buf + 46);
    g_fadt.smi_cmd = rd_le32(buf + 48);
    g_fadt.acpi_enable = buf[52];
    g_fadt.acpi_disable = buf[53];
    g_fadt.s4bios_req = buf[54];
    g_fadt.pstate_cnt = buf[55];
    g_fadt.pm1a_evt_blk = rd_le32(buf + 56);
    g_fadt.pm1b_evt_blk = rd_le32(buf + 60);
    g_fadt.pm1a_cnt_blk = rd_le32(buf + 64);
    g_fadt.pm1b_cnt_blk = rd_le32(buf + 68);
    g_fadt.pm2_cnt_blk = rd_le32(buf + 72);
    g_fadt.pm_tmr_blk = rd_le32(buf + 76);
    g_fadt.gpe0_blk = rd_le32(buf + 80);
    g_fadt.gpe1_blk = rd_le32(buf + 84);
    g_fadt.pm1_evt_len = buf[88];
    g_fadt.pm1_cnt_len = buf[89];
    g_fadt.pm2_cnt_len = buf[90];
    g_fadt.pm_tmr_len = buf[91];
    g_fadt.gpe0_blk_len = buf[92];
    g_fadt.gpe1_blk_len = buf[93];
    g_fadt.gpe1_base = buf[94];
    g_fadt.cst_cnt = buf[95];
    g_fadt.p_lvl2_lat = rd_le16(buf + 96);
    g_fadt.p_lvl3_lat = rd_le16(buf + 98);
    g_fadt.flush_size = rd_le16(buf + 100);
    g_fadt.flush_stride = rd_le16(buf + 102);
    g_fadt.duty_offset = buf[104];
    g_fadt.duty_width = buf[105];
    g_fadt.day_alrm = buf[106];
    g_fadt.mon_alrm = buf[107];
    g_fadt.century = buf[108];
    g_fadt.iapc_boot_arch = rd_le16(buf + 109);
    g_fadt.flags = rd_le32(buf + 112);

    if (tbl_len >= 140u) {
        g_fadt.x_firmware_ctrl = rd_le64(buf + 132);
    }
    if (tbl_len >= ACPI_FADT_V2_MIN_SIZE) {
        g_fadt.x_dsdt = rd_le64(buf + 140);
    }
    g_fadt.valid = 1u;
    return ACPI_OK;
}

WASM_EXPORT INT32 acpi_fadt_build_basic(
    BYTE *out, DWORD out_cap,
    DWORD firmware_ctrl, DWORD dsdt,
    BYTE pm_profile, WORD sci_int,
    DWORD smi_cmd, BYTE acpi_enable, BYTE acpi_disable,
    DWORD pm1a_evt_blk, DWORD pm1a_cnt_blk, DWORD pm_tmr_blk, DWORD gpe0_blk,
    DWORD flags,
    const BYTE *oem_id, const BYTE *oem_table_id
) {
    if (!out) return ACPI_ERR_NULL;
    if (out_cap < ACPI_FADT_V1_SIZE) return ACPI_ERR_CAPACITY;
    acpi_zero(out, ACPI_FADT_V1_SIZE);
    wr_le32(out + 36, firmware_ctrl);
    wr_le32(out + 40, dsdt);
    out[45] = pm_profile;
    wr_le16(out + 46, sci_int);
    wr_le32(out + 48, smi_cmd);
    out[52] = acpi_enable;
    out[53] = acpi_disable;
    wr_le32(out + 56, pm1a_evt_blk);
    wr_le32(out + 64, pm1a_cnt_blk);
    wr_le32(out + 76, pm_tmr_blk);
    wr_le32(out + 80, gpe0_blk);
    out[88] = 4u; /* PM1_EVT_LEN */
    out[89] = 2u; /* PM1_CNT_LEN */
    out[91] = 4u; /* PM_TMR_LEN */
    wr_le32(out + 112, flags);
    acpi_sdt_write_hdr(
        out, out_cap, ACPI_SIG_FADT, ACPI_FADT_V1_SIZE, 1u,
        oem_id, oem_table_id, 1u, 0x45424956u /* "VIBE" */, 1u
    );
    return (INT32)ACPI_FADT_V1_SIZE;
}

WASM_EXPORT BYTE  acpi_fadt_valid(void)        { return g_fadt.valid; }
WASM_EXPORT BYTE  acpi_fadt_revision(void)     { return g_fadt.revision; }
WASM_EXPORT DWORD acpi_fadt_length(void)       { return g_fadt.length; }
WASM_EXPORT DWORD acpi_fadt_firmware_ctrl(void){ return g_fadt.firmware_ctrl; }
WASM_EXPORT DWORD acpi_fadt_dsdt(void)         { return g_fadt.dsdt; }
WASM_EXPORT BYTE  acpi_fadt_pm_profile(void)   { return g_fadt.preferred_pm_profile; }
WASM_EXPORT WORD  acpi_fadt_sci_int(void)      { return g_fadt.sci_int; }
WASM_EXPORT DWORD acpi_fadt_smi_cmd(void)      { return g_fadt.smi_cmd; }
WASM_EXPORT BYTE  acpi_fadt_acpi_enable(void)  { return g_fadt.acpi_enable; }
WASM_EXPORT BYTE  acpi_fadt_acpi_disable(void) { return g_fadt.acpi_disable; }
WASM_EXPORT DWORD acpi_fadt_pm1a_evt_blk(void) { return g_fadt.pm1a_evt_blk; }
WASM_EXPORT DWORD acpi_fadt_pm1b_evt_blk(void) { return g_fadt.pm1b_evt_blk; }
WASM_EXPORT DWORD acpi_fadt_pm1a_cnt_blk(void) { return g_fadt.pm1a_cnt_blk; }
WASM_EXPORT DWORD acpi_fadt_pm1b_cnt_blk(void) { return g_fadt.pm1b_cnt_blk; }
WASM_EXPORT DWORD acpi_fadt_pm2_cnt_blk(void)  { return g_fadt.pm2_cnt_blk; }
WASM_EXPORT DWORD acpi_fadt_pm_tmr_blk(void)   { return g_fadt.pm_tmr_blk; }
WASM_EXPORT DWORD acpi_fadt_gpe0_blk(void)     { return g_fadt.gpe0_blk; }
WASM_EXPORT DWORD acpi_fadt_gpe1_blk(void)     { return g_fadt.gpe1_blk; }
WASM_EXPORT BYTE  acpi_fadt_pm1_evt_len(void)  { return g_fadt.pm1_evt_len; }
WASM_EXPORT BYTE  acpi_fadt_pm1_cnt_len(void)  { return g_fadt.pm1_cnt_len; }
WASM_EXPORT BYTE  acpi_fadt_pm_tmr_len(void)   { return g_fadt.pm_tmr_len; }
WASM_EXPORT BYTE  acpi_fadt_gpe0_blk_len(void) { return g_fadt.gpe0_blk_len; }
WASM_EXPORT BYTE  acpi_fadt_gpe1_blk_len(void) { return g_fadt.gpe1_blk_len; }
WASM_EXPORT BYTE  acpi_fadt_gpe1_base(void)    { return g_fadt.gpe1_base; }
WASM_EXPORT BYTE  acpi_fadt_day_alrm(void)     { return g_fadt.day_alrm; }
WASM_EXPORT BYTE  acpi_fadt_mon_alrm(void)     { return g_fadt.mon_alrm; }
WASM_EXPORT BYTE  acpi_fadt_century(void)      { return g_fadt.century; }
WASM_EXPORT WORD  acpi_fadt_iapc_boot_arch(void){ return g_fadt.iapc_boot_arch; }
WASM_EXPORT DWORD acpi_fadt_flags(void)        { return g_fadt.flags; }
WASM_EXPORT DWORD acpi_fadt_x_firmware_ctrl_lo(void) { return (DWORD)(g_fadt.x_firmware_ctrl & 0xFFFFFFFFu); }
WASM_EXPORT DWORD acpi_fadt_x_firmware_ctrl_hi(void) { return (DWORD)((g_fadt.x_firmware_ctrl >> 32) & 0xFFFFFFFFu); }
WASM_EXPORT DWORD acpi_fadt_x_dsdt_lo(void)    { return (DWORD)(g_fadt.x_dsdt & 0xFFFFFFFFu); }
WASM_EXPORT DWORD acpi_fadt_x_dsdt_hi(void)    { return (DWORD)((g_fadt.x_dsdt >> 32) & 0xFFFFFFFFu); }
