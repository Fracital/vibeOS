/*
 * Standalone freestanding wasm32 Intel VT-d (IOMMU) Remapping Hardware & DMAR codec.
 *
 * Origins and specifications:
 *   - Intel Virtualization Technology for Directed I/O (VT-d) Architecture
 *     Specification Rev. 3.x / 4.x:
 *       * Registers: CAP (0x08), ECAP (0x10), GCMD (0x18), GSTS (0x1C),
 *         RTADDR (0x20), FRCD (FRO + 16*n)
 *       * 16-byte Root Entry (legacy and scalable mode)
 *       * 16-byte Context Entry
 *       * 8-byte Second-Level Page Table Entry (SL-PTE) and 4/5-level indexing
 *       * 16-byte Interrupt Remapping Table Entry (IRTE, remapped format)
 *       * 16-byte Invalidation Queue Descriptors (Context-cache, IOTLB,
 *         Device-TLB, Interrupt-entry cache, Invalidation Wait)
 *       * 16-byte Fault Recording Register (FRCD)
 *       * ACPI DMAR table header & DRHD/RMRR/ATSR/RHSA/ANDD/SATC types
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static state only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp or 64-bit mul helpers (__multi3).
 *   - Exported 8-bit parameters use uint8_t to avoid signext i8 ABI issues.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Module constants ---- */

#define VTD_MODULE_VERSION         0x00010001u

/* VT-d register offsets */
#define VTD_REG_VER                0x000u
#define VTD_REG_CAP                0x008u
#define VTD_REG_ECAP               0x010u
#define VTD_REG_GCMD               0x018u
#define VTD_REG_GSTS               0x01Cu
#define VTD_REG_RTADDR             0x020u
#define VTD_REG_CCMD               0x028u
#define VTD_REG_FSTS               0x034u
#define VTD_REG_FECTL              0x038u
#define VTD_REG_FEDATA             0x03Cu
#define VTD_REG_FEADDR             0x040u
#define VTD_REG_FEUADDR            0x044u
#define VTD_REG_IQH                0x080u
#define VTD_REG_IQT                0x088u
#define VTD_REG_IQA                0x090u
#define VTD_REG_ICS                0x09Cu
#define VTD_REG_IECTL              0x0A0u
#define VTD_REG_IEDATA             0x0A4u
#define VTD_REG_IEADDR             0x0A8u
#define VTD_REG_IEUADDR            0x0ACu
#define VTD_REG_IRTA               0x0B8u

/* GSTS / GCMD bit positions */
#define VTD_GCMD_CFI               (1u << 23)
#define VTD_GCMD_SIRTP             (1u << 24)
#define VTD_GCMD_IRE               (1u << 25)
#define VTD_GCMD_QIE               (1u << 26)
#define VTD_GCMD_WBF               (1u << 27)
#define VTD_GCMD_EAFL              (1u << 28)
#define VTD_GCMD_SFL               (1u << 29)
#define VTD_GCMD_RTP               (1u << 30)
#define VTD_GCMD_TE                (1u << 31)

#define VTD_GSTS_CFIS              (1u << 23)
#define VTD_GSTS_IRTPS             (1u << 24)
#define VTD_GSTS_IRES              (1u << 25)
#define VTD_GSTS_QIES              (1u << 26)
#define VTD_GSTS_WBFS              (1u << 27)
#define VTD_GSTS_AFLS              (1u << 28)
#define VTD_GSTS_FLS               (1u << 29)
#define VTD_GSTS_RTPS              (1u << 30)
#define VTD_GSTS_TES               (1u << 31)

/* RTADDR translation table modes */
#define VTD_RTTM_LEGACY            0u
#define VTD_RTTM_SCALABLE          1u
#define VTD_RTTM_ABORT_DMA         2u
#define VTD_RTTM_RESERVED          3u

/* Context Entry translation types */
#define VTD_CT_TT_UNTRANSLATED     0u
#define VTD_CT_TT_DEV_TLB          1u
#define VTD_CT_TT_PASSTHROUGH      2u
#define VTD_CT_TT_RESERVED         3u

/* Invalidation Queue Descriptor types */
#define VTD_IQD_CC_INV             0x01u
#define VTD_IQD_IOTLB_INV          0x02u
#define VTD_IQD_DEV_TLB_INV        0x03u
#define VTD_IQD_IEC_INV            0x04u
#define VTD_IQD_INV_WAIT           0x05u

/* ACPI DMAR remapping structure types */
#define VTD_DMAR_TYPE_DRHD         0u
#define VTD_DMAR_TYPE_RMRR         1u
#define VTD_DMAR_TYPE_ATSR         2u
#define VTD_DMAR_TYPE_RHSA         3u
#define VTD_DMAR_TYPE_ANDD         4u
#define VTD_DMAR_TYPE_SATC         5u

/* Static scratch buffer (64 bytes) for JS linear-memory codec calls */
static uint8_t vtd_scratch[64];

/* ---- Static byte helpers (avoid memcpy/memset imports) ---- */

INTERNAL void vtd_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0u;
    }
}

INTERNAL uint16_t vtd_rd16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL uint32_t vtd_rd32(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

INTERNAL uint64_t vtd_rd64(const uint8_t *p) {
    uint32_t lo = vtd_rd32(p);
    uint32_t hi = vtd_rd32(p + 4);
    return (uint64_t)lo | ((uint64_t)hi << 32);
}

INTERNAL void vtd_wr32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

INTERNAL void vtd_wr64(uint8_t *p, uint64_t v) {
    vtd_wr32(p, (uint32_t)(v & 0xFFFFFFFFu));
    vtd_wr32(p + 4, (uint32_t)(v >> 32));
}

INTERNAL uint64_t vtd_join64(uint32_t lo, uint32_t hi) {
    return (uint64_t)lo | ((uint64_t)hi << 32);
}

/* ---- Decoded state structs (static storage, scalar getter exports) ---- */

typedef struct {
    uint32_t present;
    uint32_t ctp_lo;
    uint32_t ctp_hi;
    uint32_t upper_present;
    uint32_t uctp_lo;
    uint32_t uctp_hi;
} vtd_root_entry_t;

typedef struct {
    uint32_t present;
    uint32_t fpd;
    uint32_t tt;
    uint32_t slptptr_lo;
    uint32_t slptptr_hi;
    uint32_t aw;
    uint32_t avail;
    uint32_t did;
} vtd_context_entry_t;

typedef struct {
    uint32_t r;
    uint32_t w;
    uint32_t x;
    uint32_t sp;
    uint32_t accessed;
    uint32_t dirty;
    uint32_t snp;
    uint32_t tm;
    uint32_t addr_lo;
    uint32_t addr_hi;
} vtd_slpte_t;

typedef struct {
    uint32_t present;
    uint32_t fpd;
    uint32_t dm;
    uint32_t rh;
    uint32_t tm;
    uint32_t dlm;
    uint32_t avail;
    uint32_t im;
    uint32_t vector;
    uint32_t dst;
    uint32_t sid;
    uint32_t sq;
    uint32_t svt;
} vtd_irte_t;

typedef struct {
    uint32_t type;
    uint32_t gran;
    uint32_t dw;
    uint32_t dr;
    uint32_t did;
    uint32_t sid;
    uint32_t fm;
    uint32_t am;
    uint32_t ih;
    uint32_t addr_lo;
    uint32_t addr_hi;
    uint32_t maxpend;
    uint32_t size_bit;
    uint32_t iidx;
    uint32_t im;
    uint32_t int_flag;
    uint32_t status_write;
    uint32_t fence;
    uint32_t status_data;
    uint32_t status_addr_lo;
    uint32_t status_addr_hi;
} vtd_iqd_t;

typedef struct {
    uint32_t f;
    uint32_t t;
    uint32_t at;
    uint32_t sid;
    uint32_t fr;
    uint32_t pv;
    uint32_t fi_lo;
    uint32_t fi_hi;
} vtd_fault_state_t;

static vtd_root_entry_t    g_root;
static vtd_context_entry_t g_ctx;
static vtd_slpte_t         g_slpte;
static vtd_irte_t          g_irte;
static vtd_iqd_t           g_iqd;
static vtd_fault_state_t   g_fault;

/* ---- Module info & scratch buffer ---- */

WASM_EXPORT uint32_t vtd_version(void) {
    return VTD_MODULE_VERSION;
}

WASM_EXPORT uint8_t *vtd_get_scratch(void) {
    return vtd_scratch;
}

WASM_EXPORT uint32_t vtd_get_scratch_size(void) {
    return (uint32_t)sizeof(vtd_scratch);
}

WASM_EXPORT void vtd_clear_scratch(void) {
    vtd_zero(vtd_scratch, (uint32_t)sizeof(vtd_scratch));
}

/* ---- CAP register (0x08, 64-bit) bitfield extraction ---- */

WASM_EXPORT uint32_t vtd_cap_nd(uint32_t lo, uint32_t hi) {
    (void)hi;
    return lo & 0x7u;
}

WASM_EXPORT uint32_t vtd_cap_num_domains(uint32_t lo, uint32_t hi) {
    uint32_t nd = vtd_cap_nd(lo, hi);
    return 1u << (4u + (nd << 1));
}

WASM_EXPORT uint32_t vtd_cap_afl(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 3) & 1u;
}

WASM_EXPORT uint32_t vtd_cap_rwbf(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 4) & 1u;
}

WASM_EXPORT uint32_t vtd_cap_plmr(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 5) & 1u;
}

WASM_EXPORT uint32_t vtd_cap_phmr(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 6) & 1u;
}

WASM_EXPORT uint32_t vtd_cap_cm(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 7) & 1u;
}

WASM_EXPORT uint32_t vtd_cap_sagaw(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 8) & 0x1Fu;
}

WASM_EXPORT uint32_t vtd_cap_mgaw(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 16) & 0x3Fu;
}

WASM_EXPORT uint32_t vtd_cap_mgaw_bits(uint32_t lo, uint32_t hi) {
    return vtd_cap_mgaw(lo, hi) + 1u;
}

WASM_EXPORT uint32_t vtd_cap_zlr(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 22) & 1u;
}

WASM_EXPORT uint32_t vtd_cap_fro(uint32_t lo, uint32_t hi) {
    uint64_t cap = vtd_join64(lo, hi);
    return (uint32_t)((cap >> 24) & 0x3FFu);
}

WASM_EXPORT uint32_t vtd_cap_fro_offset(uint32_t lo, uint32_t hi) {
    return vtd_cap_fro(lo, hi) << 4;
}

WASM_EXPORT uint32_t vtd_cap_sllps(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 2) & 0xFu;
}

WASM_EXPORT uint32_t vtd_cap_psi(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 7) & 1u;
}

WASM_EXPORT uint32_t vtd_cap_nfr(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 8) & 0xFFu;
}

WASM_EXPORT uint32_t vtd_cap_num_frcd(uint32_t lo, uint32_t hi) {
    return vtd_cap_nfr(lo, hi) + 1u;
}

WASM_EXPORT uint32_t vtd_cap_mamv(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 16) & 0x3Fu;
}

WASM_EXPORT uint32_t vtd_cap_dwd(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 22) & 1u;
}

WASM_EXPORT uint32_t vtd_cap_drd(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 23) & 1u;
}

WASM_EXPORT uint32_t vtd_cap_fl1gp(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 24) & 1u;
}

WASM_EXPORT uint32_t vtd_cap_pi(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 27) & 1u;
}

WASM_EXPORT uint32_t vtd_cap_fl5lp(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 28) & 1u;
}

/* ---- ECAP register (0x10, 64-bit) bitfield extraction ---- */

WASM_EXPORT uint32_t vtd_ecap_c(uint32_t lo, uint32_t hi) {
    (void)hi;
    return lo & 1u;
}

WASM_EXPORT uint32_t vtd_ecap_qi(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 1) & 1u;
}

WASM_EXPORT uint32_t vtd_ecap_dt(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 2) & 1u;
}

WASM_EXPORT uint32_t vtd_ecap_ir(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 3) & 1u;
}

WASM_EXPORT uint32_t vtd_ecap_eim(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 4) & 1u;
}

WASM_EXPORT uint32_t vtd_ecap_pt(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 6) & 1u;
}

WASM_EXPORT uint32_t vtd_ecap_sc(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 7) & 1u;
}

WASM_EXPORT uint32_t vtd_ecap_iro(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 8) & 0x3FFu;
}

WASM_EXPORT uint32_t vtd_ecap_iro_offset(uint32_t lo, uint32_t hi) {
    return vtd_ecap_iro(lo, hi) << 4;
}

WASM_EXPORT uint32_t vtd_ecap_pss(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 3) & 0x1Fu;
}

WASM_EXPORT uint32_t vtd_ecap_pasid(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 8) & 1u;
}

WASM_EXPORT uint32_t vtd_ecap_smts(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 11) & 1u;
}

WASM_EXPORT uint32_t vtd_ecap_slads(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 13) & 1u;
}

WASM_EXPORT uint32_t vtd_ecap_slts(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 14) & 1u;
}

WASM_EXPORT uint32_t vtd_ecap_flts(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi >> 15) & 1u;
}

/* ---- GSTS / GCMD register helpers ---- */

WASM_EXPORT uint32_t vtd_gsts_te(uint32_t v) {
    return (v & VTD_GSTS_TES) ? 1u : 0u;
}

WASM_EXPORT uint32_t vtd_gsts_rtp(uint32_t v) {
    return (v & VTD_GSTS_RTPS) ? 1u : 0u;
}

WASM_EXPORT uint32_t vtd_gsts_wbf(uint32_t v) {
    return (v & VTD_GSTS_WBFS) ? 1u : 0u;
}

WASM_EXPORT uint32_t vtd_gsts_qie(uint32_t v) {
    return (v & VTD_GSTS_QIES) ? 1u : 0u;
}

WASM_EXPORT uint32_t vtd_gsts_ire(uint32_t v) {
    return (v & VTD_GSTS_IRES) ? 1u : 0u;
}

WASM_EXPORT uint32_t vtd_gsts_sirt(uint32_t v) {
    return (v & VTD_GSTS_IRTPS) ? 1u : 0u;
}

WASM_EXPORT uint32_t vtd_gcmd_build(uint8_t te, uint8_t rtp, uint8_t wbf,
                                    uint8_t qie, uint8_t ire, uint8_t sirt) {
    uint32_t v = 0u;
    if (te)   v |= VTD_GCMD_TE;
    if (rtp)  v |= VTD_GCMD_RTP;
    if (wbf)  v |= VTD_GCMD_WBF;
    if (qie)  v |= VTD_GCMD_QIE;
    if (ire)  v |= VTD_GCMD_IRE;
    if (sirt) v |= VTD_GCMD_SIRTP;
    return v;
}

/* ---- RTADDR (0x20, 64-bit) helpers ---- */

WASM_EXPORT uint32_t vtd_rtaddr_rttm(uint32_t lo, uint32_t hi) {
    (void)hi;
    return (lo >> 10) & 0x3u;
}

WASM_EXPORT uint32_t vtd_rtaddr_ptr_lo(uint32_t lo, uint32_t hi) {
    (void)hi;
    return lo & 0xFFFFF000u;
}

WASM_EXPORT uint32_t vtd_rtaddr_ptr_hi(uint32_t lo, uint32_t hi) {
    (void)lo;
    return hi;
}

WASM_EXPORT uint32_t vtd_rtaddr_encode_lo(uint32_t ptr_lo, uint8_t rttm) {
    return (ptr_lo & 0xFFFFF000u) | (((uint32_t)rttm & 0x3u) << 10);
}

WASM_EXPORT uint32_t vtd_rtaddr_encode_hi(uint32_t ptr_hi) {
    return ptr_hi;
}

/* ---- 16-byte Root Entry (legacy & scalable) encode/decode ---- */

WASM_EXPORT void vtd_root_encode_legacy(uint8_t *out16, uint8_t present,
                                        uint32_t ctp_lo, uint32_t ctp_hi) {
    uint64_t lo = (vtd_join64(ctp_lo, ctp_hi) & 0xFFFFFFFFFFFFF000ULL)
                | (uint64_t)(present ? 1u : 0u);
    vtd_wr64(out16, lo);
    vtd_wr64(out16 + 8, 0ULL);
}

WASM_EXPORT void vtd_root_encode_scalable(uint8_t *out16,
                                          uint8_t l_present, uint32_t lctp_lo, uint32_t lctp_hi,
                                          uint8_t u_present, uint32_t uctp_lo, uint32_t uctp_hi) {
    uint64_t lo = (vtd_join64(lctp_lo, lctp_hi) & 0xFFFFFFFFFFFFF000ULL)
                | (uint64_t)(l_present ? 1u : 0u);
    uint64_t hi = (vtd_join64(uctp_lo, uctp_hi) & 0xFFFFFFFFFFFFF000ULL)
                | (uint64_t)(u_present ? 1u : 0u);
    vtd_wr64(out16, lo);
    vtd_wr64(out16 + 8, hi);
}

WASM_EXPORT uint32_t vtd_root_decode(const uint8_t *in16) {
    uint64_t lo = vtd_rd64(in16);
    uint64_t hi = vtd_rd64(in16 + 8);
    uint64_t ctp = lo & 0xFFFFFFFFFFFFF000ULL;
    uint64_t uctp = hi & 0xFFFFFFFFFFFFF000ULL;
    g_root.present = (uint32_t)(lo & 1ULL);
    g_root.ctp_lo = (uint32_t)(ctp & 0xFFFFFFFFULL);
    g_root.ctp_hi = (uint32_t)(ctp >> 32);
    g_root.upper_present = (uint32_t)(hi & 1ULL);
    g_root.uctp_lo = (uint32_t)(uctp & 0xFFFFFFFFULL);
    g_root.uctp_hi = (uint32_t)(uctp >> 32);
    return g_root.present;
}

WASM_EXPORT uint32_t vtd_root_present(void)       { return g_root.present; }
WASM_EXPORT uint32_t vtd_root_ctp_lo(void)        { return g_root.ctp_lo; }
WASM_EXPORT uint32_t vtd_root_ctp_hi(void)        { return g_root.ctp_hi; }
WASM_EXPORT uint32_t vtd_root_upper_present(void) { return g_root.upper_present; }
WASM_EXPORT uint32_t vtd_root_uctp_lo(void)       { return g_root.uctp_lo; }
WASM_EXPORT uint32_t vtd_root_uctp_hi(void)       { return g_root.uctp_hi; }

/* ---- 16-byte Context Entry encode/decode ---- */

WASM_EXPORT void vtd_ctx_encode(uint8_t *out16, uint8_t present, uint8_t fpd,
                                uint8_t tt, uint32_t slptptr_lo, uint32_t slptptr_hi,
                                uint8_t aw, uint8_t avail, uint32_t did) {
    uint64_t lo = (vtd_join64(slptptr_lo, slptptr_hi) & 0xFFFFFFFFFFFFF000ULL)
                | (((uint64_t)(tt & 0x3u)) << 2)
                | (((uint64_t)(fpd ? 1u : 0u)) << 1)
                | ((uint64_t)(present ? 1u : 0u));
    uint64_t hi = (((uint64_t)(did & 0xFFFFu)) << 8)
                | (((uint64_t)(avail & 0xFu)) << 3)
                | ((uint64_t)(aw & 0x7u));
    vtd_wr64(out16, lo);
    vtd_wr64(out16 + 8, hi);
}

WASM_EXPORT uint32_t vtd_ctx_decode(const uint8_t *in16) {
    uint64_t lo = vtd_rd64(in16);
    uint64_t hi = vtd_rd64(in16 + 8);
    uint64_t ptr = lo & 0xFFFFFFFFFFFFF000ULL;
    g_ctx.present = (uint32_t)(lo & 1ULL);
    g_ctx.fpd = (uint32_t)((lo >> 1) & 1ULL);
    g_ctx.tt = (uint32_t)((lo >> 2) & 0x3ULL);
    g_ctx.slptptr_lo = (uint32_t)(ptr & 0xFFFFFFFFULL);
    g_ctx.slptptr_hi = (uint32_t)(ptr >> 32);
    g_ctx.aw = (uint32_t)(hi & 0x7ULL);
    g_ctx.avail = (uint32_t)((hi >> 3) & 0xFULL);
    g_ctx.did = (uint32_t)((hi >> 8) & 0xFFFFULL);
    return g_ctx.present;
}

WASM_EXPORT uint32_t vtd_ctx_present(void)    { return g_ctx.present; }
WASM_EXPORT uint32_t vtd_ctx_fpd(void)        { return g_ctx.fpd; }
WASM_EXPORT uint32_t vtd_ctx_tt(void)         { return g_ctx.tt; }
WASM_EXPORT uint32_t vtd_ctx_slptptr_lo(void) { return g_ctx.slptptr_lo; }
WASM_EXPORT uint32_t vtd_ctx_slptptr_hi(void) { return g_ctx.slptptr_hi; }
WASM_EXPORT uint32_t vtd_ctx_aw(void)         { return g_ctx.aw; }
WASM_EXPORT uint32_t vtd_ctx_avail(void)      { return g_ctx.avail; }
WASM_EXPORT uint32_t vtd_ctx_did(void)        { return g_ctx.did; }

/* ---- 8-byte Second-Level Page Table Entry (SL-PTE) encode/decode ---- */

WASM_EXPORT void vtd_slpte_encode(uint8_t *out8, uint8_t r, uint8_t w, uint8_t x,
                                  uint8_t sp, uint8_t snp, uint8_t tm,
                                  uint32_t addr_lo, uint32_t addr_hi) {
    uint64_t pte = (vtd_join64(addr_lo, addr_hi) & 0x000FFFFFFFFFF000ULL);
    if (r)   pte |= (1ULL << 0);
    if (w)   pte |= (1ULL << 1);
    if (x)   pte |= (1ULL << 2);
    if (sp)  pte |= (1ULL << 7);
    if (snp) pte |= (1ULL << 11);
    if (tm)  pte |= (1ULL << 62);
    vtd_wr64(out8, pte);
}

WASM_EXPORT void vtd_slpte_set_ad(uint8_t *inout8, uint8_t accessed, uint8_t dirty) {
    uint64_t pte = vtd_rd64(inout8);
    pte &= ~((1ULL << 8) | (1ULL << 9));
    if (accessed) pte |= (1ULL << 8);
    if (dirty)    pte |= (1ULL << 9);
    vtd_wr64(inout8, pte);
}

WASM_EXPORT uint32_t vtd_slpte_decode(const uint8_t *in8) {
    uint64_t pte = vtd_rd64(in8);
    uint64_t addr = pte & 0x000FFFFFFFFFF000ULL;
    g_slpte.r = (uint32_t)((pte >> 0) & 1ULL);
    g_slpte.w = (uint32_t)((pte >> 1) & 1ULL);
    g_slpte.x = (uint32_t)((pte >> 2) & 1ULL);
    g_slpte.sp = (uint32_t)((pte >> 7) & 1ULL);
    g_slpte.accessed = (uint32_t)((pte >> 8) & 1ULL);
    g_slpte.dirty = (uint32_t)((pte >> 9) & 1ULL);
    g_slpte.snp = (uint32_t)((pte >> 11) & 1ULL);
    g_slpte.tm = (uint32_t)((pte >> 62) & 1ULL);
    g_slpte.addr_lo = (uint32_t)(addr & 0xFFFFFFFFULL);
    g_slpte.addr_hi = (uint32_t)(addr >> 32);
    return g_slpte.r | (g_slpte.w << 1) | (g_slpte.x << 2);
}

WASM_EXPORT uint32_t vtd_slpte_r(void)        { return g_slpte.r; }
WASM_EXPORT uint32_t vtd_slpte_w(void)        { return g_slpte.w; }
WASM_EXPORT uint32_t vtd_slpte_x(void)        { return g_slpte.x; }
WASM_EXPORT uint32_t vtd_slpte_sp(void)       { return g_slpte.sp; }
WASM_EXPORT uint32_t vtd_slpte_accessed(void) { return g_slpte.accessed; }
WASM_EXPORT uint32_t vtd_slpte_dirty(void)    { return g_slpte.dirty; }
WASM_EXPORT uint32_t vtd_slpte_snp(void)      { return g_slpte.snp; }
WASM_EXPORT uint32_t vtd_slpte_tm(void)       { return g_slpte.tm; }
WASM_EXPORT uint32_t vtd_slpte_addr_lo(void)  { return g_slpte.addr_lo; }
WASM_EXPORT uint32_t vtd_slpte_addr_hi(void)  { return g_slpte.addr_hi; }

/* 4-level / 5-level page table index extraction (level: 1=PT..5=PML5) */
WASM_EXPORT uint32_t vtd_slpt_index(uint32_t addr_lo, uint32_t addr_hi, uint8_t level) {
    uint64_t addr = vtd_join64(addr_lo, addr_hi);
    uint32_t shift;
    if (level < 1u || level > 5u) {
        return 0xFFFFFFFFu;
    }
    shift = 12u + ((uint32_t)(level - 1u) * 9u);
    return (uint32_t)((addr >> shift) & 0x1FFULL);
}

WASM_EXPORT uint32_t vtd_slpt_offset_4k(uint32_t addr_lo) {
    return addr_lo & 0xFFFu;
}

WASM_EXPORT uint32_t vtd_slpt_offset_2m(uint32_t addr_lo) {
    return addr_lo & 0x1FFFFFu;
}

WASM_EXPORT uint32_t vtd_slpt_offset_1g(uint32_t addr_lo) {
    return addr_lo & 0x3FFFFFFFu;
}

/* ---- 16-byte Interrupt Remapping Table Entry (IRTE, remapped format) ---- */

WASM_EXPORT void vtd_irte_encode(uint8_t *out16,
                                 uint8_t present, uint8_t fpd, uint8_t dm,
                                 uint8_t rh, uint8_t tm, uint8_t dlm,
                                 uint8_t avail, uint8_t vector, uint32_t dst,
                                 uint32_t sid, uint8_t sq, uint8_t svt) {
    uint64_t lo = ((uint64_t)(present ? 1u : 0u))
                | (((uint64_t)(fpd ? 1u : 0u)) << 1)
                | (((uint64_t)(dm ? 1u : 0u)) << 2)
                | (((uint64_t)(rh ? 1u : 0u)) << 3)
                | (((uint64_t)(tm ? 1u : 0u)) << 4)
                | (((uint64_t)(dlm & 0x7u)) << 5)
                | (((uint64_t)(avail & 0xFu)) << 8)
                | (((uint64_t)vector) << 16)
                | (((uint64_t)dst) << 32);
    uint64_t hi = ((uint64_t)(sid & 0xFFFFu))
                | (((uint64_t)(sq & 0x3u)) << 16)
                | (((uint64_t)(svt & 0x3u)) << 18);
    vtd_wr64(out16, lo);
    vtd_wr64(out16 + 8, hi);
}

WASM_EXPORT uint32_t vtd_irte_decode(const uint8_t *in16) {
    uint64_t lo = vtd_rd64(in16);
    uint64_t hi = vtd_rd64(in16 + 8);
    g_irte.present = (uint32_t)(lo & 1ULL);
    g_irte.fpd = (uint32_t)((lo >> 1) & 1ULL);
    g_irte.dm = (uint32_t)((lo >> 2) & 1ULL);
    g_irte.rh = (uint32_t)((lo >> 3) & 1ULL);
    g_irte.tm = (uint32_t)((lo >> 4) & 1ULL);
    g_irte.dlm = (uint32_t)((lo >> 5) & 0x7ULL);
    g_irte.avail = (uint32_t)((lo >> 8) & 0xFULL);
    g_irte.im = (uint32_t)((lo >> 15) & 1ULL);
    g_irte.vector = (uint32_t)((lo >> 16) & 0xFFULL);
    g_irte.dst = (uint32_t)(lo >> 32);
    g_irte.sid = (uint32_t)(hi & 0xFFFFULL);
    g_irte.sq = (uint32_t)((hi >> 16) & 0x3ULL);
    g_irte.svt = (uint32_t)((hi >> 18) & 0x3ULL);
    return g_irte.present;
}

WASM_EXPORT uint32_t vtd_irte_present(void) { return g_irte.present; }
WASM_EXPORT uint32_t vtd_irte_fpd(void)     { return g_irte.fpd; }
WASM_EXPORT uint32_t vtd_irte_dm(void)      { return g_irte.dm; }
WASM_EXPORT uint32_t vtd_irte_rh(void)      { return g_irte.rh; }
WASM_EXPORT uint32_t vtd_irte_tm(void)      { return g_irte.tm; }
WASM_EXPORT uint32_t vtd_irte_dlm(void)     { return g_irte.dlm; }
WASM_EXPORT uint32_t vtd_irte_avail(void)   { return g_irte.avail; }
WASM_EXPORT uint32_t vtd_irte_im(void)      { return g_irte.im; }
WASM_EXPORT uint32_t vtd_irte_vector(void)  { return g_irte.vector; }
WASM_EXPORT uint32_t vtd_irte_dst(void)     { return g_irte.dst; }
WASM_EXPORT uint32_t vtd_irte_sid(void)     { return g_irte.sid; }
WASM_EXPORT uint32_t vtd_irte_sq(void)      { return g_irte.sq; }
WASM_EXPORT uint32_t vtd_irte_svt(void)     { return g_irte.svt; }

/* ---- 16-byte Invalidation Queue Descriptor encode/decode ---- */

WASM_EXPORT void vtd_iqd_encode_cc(uint8_t *out16, uint8_t gran,
                                   uint32_t did, uint32_t sid, uint8_t fm) {
    uint64_t lo = (uint64_t)VTD_IQD_CC_INV
                | (((uint64_t)(gran & 0x3u)) << 4)
                | (((uint64_t)(did & 0xFFFFu)) << 16)
                | (((uint64_t)(sid & 0xFFFFu)) << 32)
                | (((uint64_t)(fm & 0x3u)) << 48);
    vtd_wr64(out16, lo);
    vtd_wr64(out16 + 8, 0ULL);
}

WASM_EXPORT void vtd_iqd_encode_iotlb(uint8_t *out16, uint8_t gran,
                                      uint8_t dw, uint8_t dr, uint32_t did,
                                      uint8_t am, uint8_t ih,
                                      uint32_t addr_lo, uint32_t addr_hi) {
    uint64_t lo = (uint64_t)VTD_IQD_IOTLB_INV
                | (((uint64_t)(gran & 0x3u)) << 4)
                | (((uint64_t)(dw ? 1u : 0u)) << 6)
                | (((uint64_t)(dr ? 1u : 0u)) << 7)
                | (((uint64_t)(did & 0xFFFFu)) << 16);
    uint64_t hi = (vtd_join64(addr_lo, addr_hi) & 0xFFFFFFFFFFFFF000ULL)
                | (((uint64_t)(ih ? 1u : 0u)) << 6)
                | ((uint64_t)(am & 0x3Fu));
    vtd_wr64(out16, lo);
    vtd_wr64(out16 + 8, hi);
}

WASM_EXPORT void vtd_iqd_encode_dev_tlb(uint8_t *out16, uint8_t maxpend,
                                        uint32_t sid, uint8_t size_bit,
                                        uint32_t addr_lo, uint32_t addr_hi) {
    uint64_t lo = (uint64_t)VTD_IQD_DEV_TLB_INV
                | (((uint64_t)(maxpend & 0x1Fu)) << 16)
                | (((uint64_t)(sid & 0xFFFFu)) << 32);
    uint64_t hi = (vtd_join64(addr_lo, addr_hi) & 0xFFFFFFFFFFFFF000ULL)
                | ((uint64_t)(size_bit ? 1u : 0u));
    vtd_wr64(out16, lo);
    vtd_wr64(out16 + 8, hi);
}

WASM_EXPORT void vtd_iqd_encode_iec(uint8_t *out16, uint8_t gran,
                                    uint8_t im, uint32_t iidx) {
    uint64_t lo = (uint64_t)VTD_IQD_IEC_INV
                | (((uint64_t)(gran ? 1u : 0u)) << 4)
                | (((uint64_t)(im & 0x1Fu)) << 27)
                | (((uint64_t)(iidx & 0xFFFFu)) << 32);
    vtd_wr64(out16, lo);
    vtd_wr64(out16 + 8, 0ULL);
}

WASM_EXPORT void vtd_iqd_encode_wait(uint8_t *out16, uint8_t int_flag,
                                     uint8_t status_write, uint8_t fence,
                                     uint32_t status_data,
                                     uint32_t status_addr_lo, uint32_t status_addr_hi) {
    uint64_t lo = (uint64_t)VTD_IQD_INV_WAIT
                | (((uint64_t)(int_flag ? 1u : 0u)) << 4)
                | (((uint64_t)(status_write ? 1u : 0u)) << 5)
                | (((uint64_t)(fence ? 1u : 0u)) << 6)
                | (((uint64_t)status_data) << 32);
    uint64_t hi = vtd_join64(status_addr_lo, status_addr_hi) & 0xFFFFFFFFFFFFFFFCULL;
    vtd_wr64(out16, lo);
    vtd_wr64(out16 + 8, hi);
}

WASM_EXPORT uint32_t vtd_iqd_decode(const uint8_t *in16) {
    uint64_t lo = vtd_rd64(in16);
    uint64_t hi = vtd_rd64(in16 + 8);
    uint32_t i;
    uint8_t *p = (uint8_t *)&g_iqd;
    for (i = 0; i < (uint32_t)sizeof(g_iqd); i++) {
        p[i] = 0u;
    }
    g_iqd.type = (uint32_t)(lo & 0xFULL);
    if (g_iqd.type == VTD_IQD_CC_INV) {
        g_iqd.gran = (uint32_t)((lo >> 4) & 0x3ULL);
        g_iqd.did = (uint32_t)((lo >> 16) & 0xFFFFULL);
        g_iqd.sid = (uint32_t)((lo >> 32) & 0xFFFFULL);
        g_iqd.fm = (uint32_t)((lo >> 48) & 0x3ULL);
    } else if (g_iqd.type == VTD_IQD_IOTLB_INV) {
        uint64_t addr = hi & 0xFFFFFFFFFFFFF000ULL;
        g_iqd.gran = (uint32_t)((lo >> 4) & 0x3ULL);
        g_iqd.dw = (uint32_t)((lo >> 6) & 1ULL);
        g_iqd.dr = (uint32_t)((lo >> 7) & 1ULL);
        g_iqd.did = (uint32_t)((lo >> 16) & 0xFFFFULL);
        g_iqd.am = (uint32_t)(hi & 0x3FULL);
        g_iqd.ih = (uint32_t)((hi >> 6) & 1ULL);
        g_iqd.addr_lo = (uint32_t)(addr & 0xFFFFFFFFULL);
        g_iqd.addr_hi = (uint32_t)(addr >> 32);
    } else if (g_iqd.type == VTD_IQD_DEV_TLB_INV) {
        uint64_t addr = hi & 0xFFFFFFFFFFFFF000ULL;
        g_iqd.maxpend = (uint32_t)((lo >> 16) & 0x1FULL);
        g_iqd.sid = (uint32_t)((lo >> 32) & 0xFFFFULL);
        g_iqd.size_bit = (uint32_t)(hi & 1ULL);
        g_iqd.addr_lo = (uint32_t)(addr & 0xFFFFFFFFULL);
        g_iqd.addr_hi = (uint32_t)(addr >> 32);
    } else if (g_iqd.type == VTD_IQD_IEC_INV) {
        g_iqd.gran = (uint32_t)((lo >> 4) & 1ULL);
        g_iqd.im = (uint32_t)((lo >> 27) & 0x1FULL);
        g_iqd.iidx = (uint32_t)((lo >> 32) & 0xFFFFULL);
    } else if (g_iqd.type == VTD_IQD_INV_WAIT) {
        uint64_t addr = hi & 0xFFFFFFFFFFFFFFFCULL;
        g_iqd.int_flag = (uint32_t)((lo >> 4) & 1ULL);
        g_iqd.status_write = (uint32_t)((lo >> 5) & 1ULL);
        g_iqd.fence = (uint32_t)((lo >> 6) & 1ULL);
        g_iqd.status_data = (uint32_t)(lo >> 32);
        g_iqd.status_addr_lo = (uint32_t)(addr & 0xFFFFFFFFULL);
        g_iqd.status_addr_hi = (uint32_t)(addr >> 32);
    }
    return g_iqd.type;
}

WASM_EXPORT uint32_t vtd_iqd_type(void)           { return g_iqd.type; }
WASM_EXPORT uint32_t vtd_iqd_gran(void)           { return g_iqd.gran; }
WASM_EXPORT uint32_t vtd_iqd_dw(void)             { return g_iqd.dw; }
WASM_EXPORT uint32_t vtd_iqd_dr(void)             { return g_iqd.dr; }
WASM_EXPORT uint32_t vtd_iqd_did(void)            { return g_iqd.did; }
WASM_EXPORT uint32_t vtd_iqd_sid(void)            { return g_iqd.sid; }
WASM_EXPORT uint32_t vtd_iqd_fm(void)             { return g_iqd.fm; }
WASM_EXPORT uint32_t vtd_iqd_am(void)             { return g_iqd.am; }
WASM_EXPORT uint32_t vtd_iqd_ih(void)             { return g_iqd.ih; }
WASM_EXPORT uint32_t vtd_iqd_addr_lo(void)        { return g_iqd.addr_lo; }
WASM_EXPORT uint32_t vtd_iqd_addr_hi(void)        { return g_iqd.addr_hi; }
WASM_EXPORT uint32_t vtd_iqd_maxpend(void)        { return g_iqd.maxpend; }
WASM_EXPORT uint32_t vtd_iqd_size_bit(void)       { return g_iqd.size_bit; }
WASM_EXPORT uint32_t vtd_iqd_iidx(void)           { return g_iqd.iidx; }
WASM_EXPORT uint32_t vtd_iqd_im(void)             { return g_iqd.im; }
WASM_EXPORT uint32_t vtd_iqd_int_flag(void)       { return g_iqd.int_flag; }
WASM_EXPORT uint32_t vtd_iqd_status_write(void)   { return g_iqd.status_write; }
WASM_EXPORT uint32_t vtd_iqd_fence(void)          { return g_iqd.fence; }
WASM_EXPORT uint32_t vtd_iqd_status_data(void)    { return g_iqd.status_data; }
WASM_EXPORT uint32_t vtd_iqd_status_addr_lo(void) { return g_iqd.status_addr_lo; }
WASM_EXPORT uint32_t vtd_iqd_status_addr_hi(void) { return g_iqd.status_addr_hi; }

/* ---- 16-byte Fault Recording Register (FRCD) encode/decode ---- */

WASM_EXPORT void vtd_fault_encode(uint8_t *out16, uint8_t f, uint8_t t,
                                  uint8_t at, uint32_t sid, uint8_t fr,
                                  uint32_t pv, uint32_t fi_lo, uint32_t fi_hi) {
    uint64_t lo = vtd_join64(fi_lo, fi_hi) & 0xFFFFFFFFFFFFF000ULL;
    uint64_t hi = ((uint64_t)(sid & 0xFFFFu))
                | (((uint64_t)fr) << 32)
                | (((uint64_t)(pv & 0xFFFFFu)) << 40)
                | (((uint64_t)(at & 0x3u)) << 60)
                | (((uint64_t)(t ? 1u : 0u)) << 62)
                | (((uint64_t)(f ? 1u : 0u)) << 63);
    vtd_wr64(out16, lo);
    vtd_wr64(out16 + 8, hi);
}

WASM_EXPORT uint32_t vtd_fault_decode(const uint8_t *in16) {
    uint64_t lo = vtd_rd64(in16);
    uint64_t hi = vtd_rd64(in16 + 8);
    uint64_t fi = lo & 0xFFFFFFFFFFFFF000ULL;
    g_fault.fi_lo = (uint32_t)(fi & 0xFFFFFFFFULL);
    g_fault.fi_hi = (uint32_t)(fi >> 32);
    g_fault.sid = (uint32_t)(hi & 0xFFFFULL);
    g_fault.fr = (uint32_t)((hi >> 32) & 0xFFULL);
    g_fault.pv = (uint32_t)((hi >> 40) & 0xFFFFFULL);
    g_fault.at = (uint32_t)((hi >> 60) & 0x3ULL);
    g_fault.t = (uint32_t)((hi >> 62) & 1ULL);
    g_fault.f = (uint32_t)((hi >> 63) & 1ULL);
    return g_fault.f;
}

WASM_EXPORT uint32_t vtd_fault_f(void)     { return g_fault.f; }
WASM_EXPORT uint32_t vtd_fault_t(void)     { return g_fault.t; }
WASM_EXPORT uint32_t vtd_fault_at(void)    { return g_fault.at; }
WASM_EXPORT uint32_t vtd_fault_sid(void)   { return g_fault.sid; }
WASM_EXPORT uint32_t vtd_fault_fr(void)    { return g_fault.fr; }
WASM_EXPORT uint32_t vtd_fault_pv(void)    { return g_fault.pv; }
WASM_EXPORT uint32_t vtd_fault_fi_lo(void) { return g_fault.fi_lo; }
WASM_EXPORT uint32_t vtd_fault_fi_hi(void) { return g_fault.fi_hi; }

/* ---- ACPI DMAR table header & DRHD helpers ---- */

WASM_EXPORT uint32_t vtd_dmar_validate_header(const uint8_t *hdr, uint32_t len) {
    uint32_t tbl_len;
    uint32_t i;
    uint8_t sum = 0u;
    if (len < 48u) {
        return 0u;
    }
    if (hdr[0] != 'D' || hdr[1] != 'M' || hdr[2] != 'A' || hdr[3] != 'R') {
        return 0u;
    }
    tbl_len = vtd_rd32(hdr + 4);
    if (tbl_len < 48u || tbl_len > len) {
        return 0u;
    }
    for (i = 0; i < tbl_len; i++) {
        sum = (uint8_t)(sum + hdr[i]);
    }
    return (sum == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t vtd_dmar_haw(const uint8_t *hdr) {
    return (uint32_t)hdr[36] + 1u;
}

WASM_EXPORT uint32_t vtd_dmar_flags(const uint8_t *hdr) {
    return (uint32_t)hdr[37];
}

WASM_EXPORT uint32_t vtd_dmar_struct_type(const uint8_t *p) {
    return (uint32_t)vtd_rd16(p);
}

WASM_EXPORT uint32_t vtd_dmar_struct_len(const uint8_t *p) {
    return (uint32_t)vtd_rd16(p + 2);
}

WASM_EXPORT uint32_t vtd_drhd_flags(const uint8_t *p) {
    return (uint32_t)p[4];
}

WASM_EXPORT uint32_t vtd_drhd_segment(const uint8_t *p) {
    return (uint32_t)vtd_rd16(p + 6);
}

WASM_EXPORT uint32_t vtd_drhd_base_lo(const uint8_t *p) {
    return vtd_rd32(p + 8);
}

WASM_EXPORT uint32_t vtd_drhd_base_hi(const uint8_t *p) {
    return vtd_rd32(p + 12);
}
