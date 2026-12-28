/*
 * Standalone freestanding wasm32 Intel SGX and TDX codec.
 *
 * Implements Intel SDM Vol. 3D SGX structures and Intel TDX Module v1.5 ABI
 * helpers in pure C with zero libc or runtime imports:
 *   - SGX SECS (4096 B): SIZE (power-of-2 >= 4096), BASEADDR alignment,
 *     SSAFRAMESIZE, MISCSELECT, ATTRIBUTES (INIT, DEBUG, MODE64BIT,
 *     PROVISIONKEY, EINITTOKENKEY, CET, KSS, AEXNOTIFY + XFRM),
 *     MRENCLAVE / MRSIGNER offset helpers, ISVPRODID, ISVSVN, validation.
 *   - SGX TCS (4096 B): STATE, FLAGS (DBGOPTIN), OSSA, CSSA, NSSA,
 *     OENTRY, AEP, OFSBASE, OGSBASE, FSLIMIT, GSLIMIT, validation.
 *   - SGX SIGSTRUCT (1808 B): HEADER (16 B constant), VENDOR, DATE (BCD),
 *     HEADER2 (16 B constant), SWDEFINED, MODULUS / EXPONENT / SIGNATURE /
 *     Q1 / Q2 offset helpers, MISCSELECT, MISCMASK, ATTRIBUTES,
 *     ATTRIBUTEMASK, ENCLAVEHASH, ISVPRODID, ISVSVN, validation.
 *   - SGX EREPORT / REPORT (432 B; REPORTBODY 384 B): CPUSVN, MISCSELECT,
 *     ATTRIBUTES, MRENCLAVE, MRSIGNER, ISVPRODID, ISVSVN, REPORTDATA,
 *     KEYID, MAC offset and read/write helpers.
 *   - TDX TDCALL / TDG.VP.VMCALL leaf IDs, status code classifier,
 *     TDCS metadata constants, and GPA shared-bit helpers for 48-bit and
 *     52-bit GPAW.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - Volatile byte loops instead of memcpy/memset (-fno-builtin).
 *   - No 64-bit multiplies (avoid __multi3).
 *   - Exported 8-bit parameters use uint8_t to avoid signext i8 ABI issues.
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

#define SGX_TDX_MODULE_VERSION 0x00010500u

/* ---- Status / error codes ---- */

#define SGX_OK                0
#define SGX_ERR_NULL          (-1)
#define SGX_ERR_SIZE          (-2)
#define SGX_ERR_ALIGN         (-3)
#define SGX_ERR_RANGE         (-4)
#define SGX_ERR_HEADER        (-5)
#define SGX_ERR_FLAGS         (-6)
#define SGX_ERR_RESERVED      (-7)
#define SGX_ERR_BCD_DATE      (-8)
#define SGX_ERR_GPAW          (-9)

/* ---- Structure sizes ---- */

#define SGX_PAGE_SIZE         4096u
#define SGX_SECS_SIZE         4096u
#define SGX_TCS_SIZE          4096u
#define SGX_SIGSTRUCT_SIZE    1808u
#define SGX_REPORTBODY_SIZE   384u
#define SGX_REPORT_SIZE       432u

/* ---- SGX SECS offsets (Intel SDM Vol. 3D) ---- */

#define SECS_OFF_SIZE         0x000u
#define SECS_OFF_BASEADDR     0x008u
#define SECS_OFF_SSAFRAMESIZE 0x010u
#define SECS_OFF_MISCSELECT   0x014u
#define SECS_OFF_RESERVED1    0x018u
#define SECS_OFF_ATTR_FLAGS   0x030u
#define SECS_OFF_ATTR_XFRM    0x038u
#define SECS_OFF_MRENCLAVE    0x040u
#define SECS_OFF_RESERVED2    0x060u
#define SECS_OFF_MRSIGNER     0x080u
#define SECS_OFF_RESERVED3    0x0A0u
#define SECS_OFF_ISVPRODID    0x100u
#define SECS_OFF_ISVSVN       0x102u

#define SECS_HASH_SIZE        32u
#define SECS_RESERVED1_SIZE   24u
#define SECS_RESERVED2_SIZE   32u
#define SECS_RESERVED3_SIZE   96u

/* SGX ATTRIBUTES.FLAGS bits (low 32 bits) */
#define SGX_ATTR_FLAG_INIT          (1u << 0)
#define SGX_ATTR_FLAG_DEBUG         (1u << 1)
#define SGX_ATTR_FLAG_MODE64BIT     (1u << 2)
#define SGX_ATTR_FLAG_PROVISIONKEY  (1u << 4)
#define SGX_ATTR_FLAG_EINITTOKENKEY (1u << 5)
#define SGX_ATTR_FLAG_CET           (1u << 6)
#define SGX_ATTR_FLAG_KSS           (1u << 7)
#define SGX_ATTR_FLAG_AEXNOTIFY     (1u << 10)
#define SGX_ATTR_KNOWN_MASK         (SGX_ATTR_FLAG_INIT | \
                                     SGX_ATTR_FLAG_DEBUG | \
                                     SGX_ATTR_FLAG_MODE64BIT | \
                                     SGX_ATTR_FLAG_PROVISIONKEY | \
                                     SGX_ATTR_FLAG_EINITTOKENKEY | \
                                     SGX_ATTR_FLAG_CET | \
                                     SGX_ATTR_FLAG_KSS | \
                                     SGX_ATTR_FLAG_AEXNOTIFY)

/* SGX XFRM minimum required bits (x87 + SSE) */
#define SGX_XFRM_LEGACY_SSE   0x00000003u

/* SGX MISCSELECT bits */
#define SGX_MISC_EXINFO       (1u << 0)
#define SGX_MISC_CPINFO       (1u << 1)

/* ---- SGX TCS offsets (Intel SDM Vol. 3D) ---- */

#define TCS_OFF_STATE         0x000u
#define TCS_OFF_FLAGS         0x008u
#define TCS_OFF_OSSA          0x010u
#define TCS_OFF_CSSA          0x018u
#define TCS_OFF_NSSA          0x01Cu
#define TCS_OFF_OENTRY        0x020u
#define TCS_OFF_AEP           0x028u
#define TCS_OFF_OFSBASE       0x030u
#define TCS_OFF_OGSBASE       0x038u
#define TCS_OFF_FSLIMIT       0x040u
#define TCS_OFF_GSLIMIT       0x044u
#define TCS_OFF_RESERVED      0x048u

#define TCS_STATE_INACTIVE    0u
#define TCS_STATE_ACTIVE      1u
#define TCS_FLAG_DBGOPTIN     (1u << 0)

/* ---- SGX SIGSTRUCT offsets (Intel SDM Vol. 3D) ---- */

#define SIG_OFF_HEADER        0x000u
#define SIG_OFF_VENDOR        0x010u
#define SIG_OFF_DATE          0x014u
#define SIG_OFF_HEADER2       0x018u
#define SIG_OFF_SWDEFINED     0x028u
#define SIG_OFF_MODULUS       0x080u
#define SIG_OFF_EXPONENT      0x200u
#define SIG_OFF_SIGNATURE     0x204u
#define SIG_OFF_MISCSELECT    0x384u
#define SIG_OFF_MISCMASK      0x388u
#define SIG_OFF_ATTR_FLAGS    0x3A0u
#define SIG_OFF_ATTR_XFRM     0x3A8u
#define SIG_OFF_ATTRMASK_FLG  0x3B0u
#define SIG_OFF_ATTRMASK_XFRM 0x3B8u
#define SIG_OFF_ENCLAVEHASH   0x3C0u
#define SIG_OFF_ISVPRODID     0x400u
#define SIG_OFF_ISVSVN        0x402u
#define SIG_OFF_Q1            0x410u
#define SIG_OFF_Q2            0x590u

#define SIG_HEADER_SIZE       16u
#define SIG_MODULUS_SIZE      384u
#define SIG_SIGNATURE_SIZE    384u
#define SIG_Q_SIZE            384u
#define SIG_VENDOR_INTEL      0x00008086u
#define SIG_VENDOR_NON_INTEL  0x00000000u

/* ---- SGX EREPORT / REPORT offsets (Intel SDM Vol. 3D) ---- */

#define RPT_OFF_CPUSVN        0x000u
#define RPT_OFF_MISCSELECT    0x010u
#define RPT_OFF_ATTR_FLAGS    0x030u
#define RPT_OFF_ATTR_XFRM     0x038u
#define RPT_OFF_MRENCLAVE     0x040u
#define RPT_OFF_MRSIGNER      0x080u
#define RPT_OFF_ISVPRODID     0x100u
#define RPT_OFF_ISVSVN        0x102u
#define RPT_OFF_REPORTDATA    0x140u
#define RPT_OFF_KEYID         0x180u
#define RPT_OFF_MAC           0x1A0u

#define RPT_CPUSVN_SIZE       16u
#define RPT_REPORTDATA_SIZE   64u
#define RPT_KEYID_SIZE        32u
#define RPT_MAC_SIZE          16u

/* ---- TDX Module v1.5 ABI constants ---- */

#define TDX_TDCS_PAGES        16u
#define TDX_TDCS_SIZE         65536u
#define TDX_TDCS_OP_STATE_OFF 0x008u

/* TDCALL leaf IDs */
#define TDG_VP_VMCALL         0u
#define TDG_VP_INFO           1u
#define TDG_MR_RTMR_EXTEND    2u
#define TDG_VP_VEINFO_GET     3u
#define TDG_MR_REPORT         4u
#define TDG_VP_CPUIDVE_SET    5u
#define TDG_MEM_PAGE_ACCEPT   6u
#define TDG_VM_RD             7u
#define TDG_VM_WR             8u
#define TDG_VP_RD             9u
#define TDG_VP_WR             10u
#define TDG_SYS_RD            11u
#define TDG_SYS_RDALL         12u
#define TDG_MEM_PAGE_ATTR_RD  23u
#define TDG_MEM_PAGE_ATTR_WR  24u

/* TDG.VP.VMCALL subfunction leaf IDs (R11) */
#define TDVMCALL_CPUID        0x0000Au
#define TDVMCALL_HALT         0x0000Cu
#define TDVMCALL_IO           0x0001Eu
#define TDVMCALL_RDMSR        0x0001Fu
#define TDVMCALL_WRMSR        0x00020u
#define TDVMCALL_MMIO         0x00030u
#define TDVMCALL_PCONFIG      0x00041u
#define TDVMCALL_MAP_GPA      0x10001u
#define TDVMCALL_GET_QUOTE    0x10002u
#define TDVMCALL_FATAL_ERROR  0x10003u
#define TDVMCALL_SETUP_NOTIFY 0x10004u

/* TDX completion status upper-32-bit classifications */
#define TDX_ST_CLASS_SUCCESS       0u
#define TDX_ST_CLASS_WARNING       1u
#define TDX_ST_CLASS_RECOVERABLE   2u
#define TDX_ST_CLASS_FATAL         3u

#define TDX_STATUS_BIT_ERROR       0x80000000u /* bit 63 */
#define TDX_STATUS_BIT_NON_RECOV   0x40000000u /* bit 62 */
#define TDX_STATUS_BIT_HOST_RECOV  0x20000000u /* bit 61 */
#define TDX_STATUS_BIT_HOST_PRIO   0x10000000u /* bit 60 */

/* Well-known TDX status upper-32-bit codes */
#define TDX_HI_SUCCESS             0x00000000u
#define TDX_HI_NON_RECOV_VCPU      0x80000000u
#define TDX_HI_OPERAND_INVALID     0xC0000100u
#define TDX_HI_OPERAND_ADDR_RANGE  0xC0000101u
#define TDX_HI_OPERAND_BUSY        0x80000200u
#define TDX_HI_OPERAND_BUSY_HOST   0x80000202u
#define TDX_HI_NO_VALID_VE_INFO    0x80000600u
#define TDX_HI_INVALID_RESUMPTION  0xC0000700u
#define TDX_HI_PAGE_ALREADY_ACCEPT 0xC0000B0Au
#define TDX_HI_PAGE_SIZE_MISMATCH  0xC0000B0Bu

/* TDX status identifier codes returned by classifier */
#define TDX_STATUS_ID_UNKNOWN          0u
#define TDX_STATUS_ID_SUCCESS          1u
#define TDX_STATUS_ID_OPERAND_INVALID  2u
#define TDX_STATUS_ID_OPERAND_RANGE    3u
#define TDX_STATUS_ID_OPERAND_BUSY     4u
#define TDX_STATUS_ID_NO_VE_INFO       5u
#define TDX_STATUS_ID_INVALID_RESUME   6u
#define TDX_STATUS_ID_ALREADY_ACCEPTED 7u
#define TDX_STATUS_ID_PAGE_MISMATCH    8u

/* ---- Scratch static buffers (avoid stack growth) ---- */

static uint8_t g_secs_buf[SGX_SECS_SIZE];
static uint8_t g_tcs_buf[SGX_TCS_SIZE];
static uint8_t g_sig_buf[SGX_SIGSTRUCT_SIZE];
static uint8_t g_rpt_buf[SGX_REPORT_SIZE];

/* SIGSTRUCT constant headers from Intel SDM Vol. 3D */
static const uint8_t SIG_HEADER_CONST[16] = {
    0x06u, 0x00u, 0x00u, 0x00u, 0xE1u, 0x00u, 0x00u, 0x00u,
    0x00u, 0x00u, 0x01u, 0x00u, 0x00u, 0x00u, 0x00u, 0x00u
};

static const uint8_t SIG_HEADER2_CONST[16] = {
    0x01u, 0x01u, 0x00u, 0x00u, 0x60u, 0x00u, 0x00u, 0x00u,
    0x60u, 0x00u, 0x00u, 0x01u, 0x00u, 0x00u, 0x00u, 0x00u
};

/* ---- Internal freestanding memory & endian helpers ---- */

INTERNAL void mem_zero(uint8_t *dst, uint32_t len) {
    volatile uint8_t *p = dst;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        p[i] = 0u;
    }
}

INTERNAL void mem_copy(uint8_t *dst, const uint8_t *src, uint32_t len) {
    volatile uint8_t *d = dst;
    const volatile uint8_t *s = src;
    uint32_t i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL int mem_eq(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0;
        }
    }
    return 1;
}

INTERNAL int mem_is_zero(const uint8_t *p, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (p[i] != 0u) {
            return 0;
        }
    }
    return 1;
}

INTERNAL uint16_t rd_le16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

INTERNAL uint32_t rd_le32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

INTERNAL void wr_le16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

INTERNAL void wr_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

INTERNAL void wr_le64(uint8_t *p, uint32_t lo, uint32_t hi) {
    wr_le32(p, lo);
    wr_le32(p + 4u, hi);
}

INTERNAL uint32_t is_pow2_u64(uint32_t lo, uint32_t hi) {
    /* Exactly one bit set across 64 bits. */
    uint32_t lo_pow = (lo != 0u) && ((lo & (lo - 1u)) == 0u);
    uint32_t hi_pow = (hi != 0u) && ((hi & (hi - 1u)) == 0u);
    if (hi == 0u) {
        return lo_pow;
    }
    if (lo == 0u) {
        return hi_pow;
    }
    return 0u;
}

INTERNAL uint32_t is_aligned_to_pow2_u64(uint32_t base_lo, uint32_t base_hi,
                                         uint32_t size_lo, uint32_t size_hi) {
    /* Requires size to be a power of 2. */
    uint32_t mask_lo;
    uint32_t mask_hi;
    if (size_hi == 0u) {
        mask_lo = size_lo - 1u;
        mask_hi = 0u;
    } else {
        mask_lo = 0xFFFFFFFFu;
        mask_hi = size_hi - 1u;
    }
    return ((base_lo & mask_lo) == 0u) && ((base_hi & mask_hi) == 0u);
}

INTERNAL uint32_t is_bcd_digit(uint32_t nibble) {
    return nibble <= 9u;
}

/* ---- Module info & static buffer accessors ---- */

WASM_EXPORT uint32_t sgx_tdx_version(void) {
    return SGX_TDX_MODULE_VERSION;
}

WASM_EXPORT uint32_t sgx_secs_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_secs_buf;
}

WASM_EXPORT uint32_t sgx_tcs_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_tcs_buf;
}

WASM_EXPORT uint32_t sgx_sig_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_sig_buf;
}

WASM_EXPORT uint32_t sgx_report_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_rpt_buf;
}

/* ---- SGX SECS helpers ---- */

WASM_EXPORT uint32_t sgx_secs_size_bytes(void) {
    return SGX_SECS_SIZE;
}

WASM_EXPORT uint32_t sgx_secs_mrenclave_offset(void) {
    return SECS_OFF_MRENCLAVE;
}

WASM_EXPORT uint32_t sgx_secs_mrsigner_offset(void) {
    return SECS_OFF_MRSIGNER;
}

WASM_EXPORT int32_t sgx_secs_init(uint8_t *buf, uint32_t buf_len,
                                  uint32_t size_lo, uint32_t size_hi,
                                  uint32_t base_lo, uint32_t base_hi,
                                  uint32_t ssa_frame_pages,
                                  uint32_t miscselect,
                                  uint32_t attr_flags,
                                  uint32_t attr_xfrm,
                                  uint32_t isvprodid,
                                  uint32_t isvsvn) {
    if (!buf) {
        return SGX_ERR_NULL;
    }
    if (buf_len < SGX_SECS_SIZE) {
        return SGX_ERR_SIZE;
    }
    mem_zero(buf, SGX_SECS_SIZE);
    wr_le64(buf + SECS_OFF_SIZE, size_lo, size_hi);
    wr_le64(buf + SECS_OFF_BASEADDR, base_lo, base_hi);
    wr_le32(buf + SECS_OFF_SSAFRAMESIZE, ssa_frame_pages);
    wr_le32(buf + SECS_OFF_MISCSELECT, miscselect);
    wr_le64(buf + SECS_OFF_ATTR_FLAGS, attr_flags, 0u);
    wr_le64(buf + SECS_OFF_ATTR_XFRM, attr_xfrm, 0u);
    wr_le16(buf + SECS_OFF_ISVPRODID, (uint16_t)(isvprodid & 0xFFFFu));
    wr_le16(buf + SECS_OFF_ISVSVN, (uint16_t)(isvsvn & 0xFFFFu));
    return SGX_OK;
}

WASM_EXPORT int32_t sgx_secs_validate(const uint8_t *buf, uint32_t buf_len) {
    uint32_t size_lo, size_hi;
    uint32_t base_lo, base_hi;
    uint32_t ssa_pages;
    uint32_t attr_flags, attr_flags_hi;
    uint32_t attr_xfrm;

    if (!buf) {
        return SGX_ERR_NULL;
    }
    if (buf_len < SGX_SECS_SIZE) {
        return SGX_ERR_SIZE;
    }
    size_lo = rd_le32(buf + SECS_OFF_SIZE);
    size_hi = rd_le32(buf + SECS_OFF_SIZE + 4u);
    if (!is_pow2_u64(size_lo, size_hi)) {
        return SGX_ERR_SIZE;
    }
    if (size_hi == 0u && size_lo < SGX_PAGE_SIZE) {
        return SGX_ERR_SIZE;
    }
    base_lo = rd_le32(buf + SECS_OFF_BASEADDR);
    base_hi = rd_le32(buf + SECS_OFF_BASEADDR + 4u);
    if (!is_aligned_to_pow2_u64(base_lo, base_hi, size_lo, size_hi)) {
        return SGX_ERR_ALIGN;
    }
    ssa_pages = rd_le32(buf + SECS_OFF_SSAFRAMESIZE);
    if (ssa_pages == 0u) {
        return SGX_ERR_RANGE;
    }
    if (!mem_is_zero(buf + SECS_OFF_RESERVED1, SECS_RESERVED1_SIZE)) {
        return SGX_ERR_RESERVED;
    }
    if (!mem_is_zero(buf + SECS_OFF_RESERVED2, SECS_RESERVED2_SIZE)) {
        return SGX_ERR_RESERVED;
    }
    attr_flags = rd_le32(buf + SECS_OFF_ATTR_FLAGS);
    attr_flags_hi = rd_le32(buf + SECS_OFF_ATTR_FLAGS + 4u);
    if (attr_flags_hi != 0u || (attr_flags & ~SGX_ATTR_KNOWN_MASK) != 0u) {
        return SGX_ERR_FLAGS;
    }
    attr_xfrm = rd_le32(buf + SECS_OFF_ATTR_XFRM);
    if ((attr_xfrm & SGX_XFRM_LEGACY_SSE) != SGX_XFRM_LEGACY_SSE) {
        return SGX_ERR_FLAGS;
    }
    return SGX_OK;
}

WASM_EXPORT uint32_t sgx_secs_get_size_lo(const uint8_t *buf) {
    return buf ? rd_le32(buf + SECS_OFF_SIZE) : 0u;
}

WASM_EXPORT uint32_t sgx_secs_get_size_hi(const uint8_t *buf) {
    return buf ? rd_le32(buf + SECS_OFF_SIZE + 4u) : 0u;
}

WASM_EXPORT uint32_t sgx_secs_get_base_lo(const uint8_t *buf) {
    return buf ? rd_le32(buf + SECS_OFF_BASEADDR) : 0u;
}

WASM_EXPORT uint32_t sgx_secs_get_base_hi(const uint8_t *buf) {
    return buf ? rd_le32(buf + SECS_OFF_BASEADDR + 4u) : 0u;
}

WASM_EXPORT uint32_t sgx_secs_get_ssaframesize(const uint8_t *buf) {
    return buf ? rd_le32(buf + SECS_OFF_SSAFRAMESIZE) : 0u;
}

WASM_EXPORT uint32_t sgx_secs_get_miscselect(const uint8_t *buf) {
    return buf ? rd_le32(buf + SECS_OFF_MISCSELECT) : 0u;
}

WASM_EXPORT uint32_t sgx_secs_get_attr_flags(const uint8_t *buf) {
    return buf ? rd_le32(buf + SECS_OFF_ATTR_FLAGS) : 0u;
}

WASM_EXPORT uint32_t sgx_secs_get_attr_xfrm(const uint8_t *buf) {
    return buf ? rd_le32(buf + SECS_OFF_ATTR_XFRM) : 0u;
}

WASM_EXPORT uint32_t sgx_secs_get_isvprodid(const uint8_t *buf) {
    return buf ? (uint32_t)rd_le16(buf + SECS_OFF_ISVPRODID) : 0u;
}

WASM_EXPORT uint32_t sgx_secs_get_isvsvn(const uint8_t *buf) {
    return buf ? (uint32_t)rd_le16(buf + SECS_OFF_ISVSVN) : 0u;
}

WASM_EXPORT int32_t sgx_secs_set_mrenclave(uint8_t *buf, uint32_t buf_len,
                                           const uint8_t *hash32) {
    if (!buf || !hash32) {
        return SGX_ERR_NULL;
    }
    if (buf_len < SGX_SECS_SIZE) {
        return SGX_ERR_SIZE;
    }
    mem_copy(buf + SECS_OFF_MRENCLAVE, hash32, SECS_HASH_SIZE);
    return SGX_OK;
}

WASM_EXPORT int32_t sgx_secs_set_mrsigner(uint8_t *buf, uint32_t buf_len,
                                          const uint8_t *hash32) {
    if (!buf || !hash32) {
        return SGX_ERR_NULL;
    }
    if (buf_len < SGX_SECS_SIZE) {
        return SGX_ERR_SIZE;
    }
    mem_copy(buf + SECS_OFF_MRSIGNER, hash32, SECS_HASH_SIZE);
    return SGX_OK;
}

WASM_EXPORT uint32_t sgx_attr_has_flag(uint32_t attr_flags, uint32_t flag_mask) {
    return (attr_flags & flag_mask) == flag_mask ? 1u : 0u;
}

WASM_EXPORT uint32_t sgx_attr_flag_init(void) { return SGX_ATTR_FLAG_INIT; }
WASM_EXPORT uint32_t sgx_attr_flag_debug(void) { return SGX_ATTR_FLAG_DEBUG; }
WASM_EXPORT uint32_t sgx_attr_flag_mode64bit(void) { return SGX_ATTR_FLAG_MODE64BIT; }
WASM_EXPORT uint32_t sgx_attr_flag_provisionkey(void) { return SGX_ATTR_FLAG_PROVISIONKEY; }
WASM_EXPORT uint32_t sgx_attr_flag_einittokenkey(void) { return SGX_ATTR_FLAG_EINITTOKENKEY; }
WASM_EXPORT uint32_t sgx_attr_flag_kss(void) { return SGX_ATTR_FLAG_KSS; }

/* ---- SGX TCS helpers ---- */

WASM_EXPORT uint32_t sgx_tcs_size_bytes(void) {
    return SGX_TCS_SIZE;
}

WASM_EXPORT int32_t sgx_tcs_encode(uint8_t *buf, uint32_t buf_len,
                                   uint32_t state,
                                   uint32_t flags,
                                   uint32_t ossa_lo, uint32_t ossa_hi,
                                   uint32_t cssa,
                                   uint32_t nssa,
                                   uint32_t oentry_lo, uint32_t oentry_hi,
                                   uint32_t aep_lo, uint32_t aep_hi,
                                   uint32_t ofsbase_lo, uint32_t ofsbase_hi,
                                   uint32_t ogsbase_lo, uint32_t ogsbase_hi,
                                   uint32_t fslimit,
                                   uint32_t gslimit) {
    if (!buf) {
        return SGX_ERR_NULL;
    }
    if (buf_len < SGX_TCS_SIZE) {
        return SGX_ERR_SIZE;
    }
    mem_zero(buf, SGX_TCS_SIZE);
    wr_le64(buf + TCS_OFF_STATE, state, 0u);
    wr_le64(buf + TCS_OFF_FLAGS, flags, 0u);
    wr_le64(buf + TCS_OFF_OSSA, ossa_lo, ossa_hi);
    wr_le32(buf + TCS_OFF_CSSA, cssa);
    wr_le32(buf + TCS_OFF_NSSA, nssa);
    wr_le64(buf + TCS_OFF_OENTRY, oentry_lo, oentry_hi);
    wr_le64(buf + TCS_OFF_AEP, aep_lo, aep_hi);
    wr_le64(buf + TCS_OFF_OFSBASE, ofsbase_lo, ofsbase_hi);
    wr_le64(buf + TCS_OFF_OGSBASE, ogsbase_lo, ogsbase_hi);
    wr_le32(buf + TCS_OFF_FSLIMIT, fslimit);
    wr_le32(buf + TCS_OFF_GSLIMIT, gslimit);
    return SGX_OK;
}

WASM_EXPORT int32_t sgx_tcs_validate(const uint8_t *buf, uint32_t buf_len) {
    uint32_t state_lo, state_hi;
    uint32_t flags_lo, flags_hi;
    uint32_t ossa_lo;
    uint32_t cssa, nssa;

    if (!buf) {
        return SGX_ERR_NULL;
    }
    if (buf_len < SGX_TCS_SIZE) {
        return SGX_ERR_SIZE;
    }
    state_lo = rd_le32(buf + TCS_OFF_STATE);
    state_hi = rd_le32(buf + TCS_OFF_STATE + 4u);
    if (state_hi != 0u || (state_lo != TCS_STATE_INACTIVE && state_lo != TCS_STATE_ACTIVE)) {
        return SGX_ERR_RANGE;
    }
    flags_lo = rd_le32(buf + TCS_OFF_FLAGS);
    flags_hi = rd_le32(buf + TCS_OFF_FLAGS + 4u);
    if (flags_hi != 0u || (flags_lo & ~TCS_FLAG_DBGOPTIN) != 0u) {
        return SGX_ERR_FLAGS;
    }
    ossa_lo = rd_le32(buf + TCS_OFF_OSSA);
    if ((ossa_lo & (SGX_PAGE_SIZE - 1u)) != 0u) {
        return SGX_ERR_ALIGN;
    }
    cssa = rd_le32(buf + TCS_OFF_CSSA);
    nssa = rd_le32(buf + TCS_OFF_NSSA);
    if (nssa == 0u || cssa >= nssa) {
        return SGX_ERR_RANGE;
    }
    return SGX_OK;
}

WASM_EXPORT uint32_t sgx_tcs_get_state(const uint8_t *buf) {
    return buf ? rd_le32(buf + TCS_OFF_STATE) : 0u;
}

WASM_EXPORT uint32_t sgx_tcs_get_flags(const uint8_t *buf) {
    return buf ? rd_le32(buf + TCS_OFF_FLAGS) : 0u;
}

WASM_EXPORT uint32_t sgx_tcs_get_ossa_lo(const uint8_t *buf) {
    return buf ? rd_le32(buf + TCS_OFF_OSSA) : 0u;
}

WASM_EXPORT uint32_t sgx_tcs_get_cssa(const uint8_t *buf) {
    return buf ? rd_le32(buf + TCS_OFF_CSSA) : 0u;
}

WASM_EXPORT uint32_t sgx_tcs_get_nssa(const uint8_t *buf) {
    return buf ? rd_le32(buf + TCS_OFF_NSSA) : 0u;
}

WASM_EXPORT uint32_t sgx_tcs_get_oentry_lo(const uint8_t *buf) {
    return buf ? rd_le32(buf + TCS_OFF_OENTRY) : 0u;
}

WASM_EXPORT uint32_t sgx_tcs_get_aep_lo(const uint8_t *buf) {
    return buf ? rd_le32(buf + TCS_OFF_AEP) : 0u;
}

WASM_EXPORT uint32_t sgx_tcs_get_ofsbase_lo(const uint8_t *buf) {
    return buf ? rd_le32(buf + TCS_OFF_OFSBASE) : 0u;
}

WASM_EXPORT uint32_t sgx_tcs_get_ogsbase_lo(const uint8_t *buf) {
    return buf ? rd_le32(buf + TCS_OFF_OGSBASE) : 0u;
}

WASM_EXPORT uint32_t sgx_tcs_get_fslimit(const uint8_t *buf) {
    return buf ? rd_le32(buf + TCS_OFF_FSLIMIT) : 0u;
}

WASM_EXPORT uint32_t sgx_tcs_get_gslimit(const uint8_t *buf) {
    return buf ? rd_le32(buf + TCS_OFF_GSLIMIT) : 0u;
}

/* ---- SGX SIGSTRUCT helpers ---- */

WASM_EXPORT uint32_t sgx_sig_size_bytes(void) {
    return SGX_SIGSTRUCT_SIZE;
}

WASM_EXPORT uint32_t sgx_sig_modulus_offset(void) {
    return SIG_OFF_MODULUS;
}

WASM_EXPORT uint32_t sgx_sig_exponent_offset(void) {
    return SIG_OFF_EXPONENT;
}

WASM_EXPORT uint32_t sgx_sig_signature_offset(void) {
    return SIG_OFF_SIGNATURE;
}

WASM_EXPORT uint32_t sgx_sig_enclavehash_offset(void) {
    return SIG_OFF_ENCLAVEHASH;
}

WASM_EXPORT int32_t sgx_sig_init(uint8_t *buf, uint32_t buf_len,
                                 uint32_t vendor,
                                 uint32_t date_bcd,
                                 uint32_t swdefined,
                                 uint32_t exponent,
                                 uint32_t miscselect,
                                 uint32_t attr_flags,
                                 uint32_t attr_xfrm,
                                 uint32_t isvprodid,
                                 uint32_t isvsvn) {
    if (!buf) {
        return SGX_ERR_NULL;
    }
    if (buf_len < SGX_SIGSTRUCT_SIZE) {
        return SGX_ERR_SIZE;
    }
    mem_zero(buf, SGX_SIGSTRUCT_SIZE);
    mem_copy(buf + SIG_OFF_HEADER, SIG_HEADER_CONST, SIG_HEADER_SIZE);
    wr_le32(buf + SIG_OFF_VENDOR, vendor);
    wr_le32(buf + SIG_OFF_DATE, date_bcd);
    mem_copy(buf + SIG_OFF_HEADER2, SIG_HEADER2_CONST, SIG_HEADER_SIZE);
    wr_le32(buf + SIG_OFF_SWDEFINED, swdefined);
    wr_le32(buf + SIG_OFF_EXPONENT, exponent);
    wr_le32(buf + SIG_OFF_MISCSELECT, miscselect);
    wr_le32(buf + SIG_OFF_MISCMASK, 0xFFFFFFFFu);
    wr_le64(buf + SIG_OFF_ATTR_FLAGS, attr_flags, 0u);
    wr_le64(buf + SIG_OFF_ATTR_XFRM, attr_xfrm, 0u);
    wr_le64(buf + SIG_OFF_ATTRMASK_FLG, 0xFFFFFFFFu, 0xFFFFFFFFu);
    wr_le64(buf + SIG_OFF_ATTRMASK_XFRM, 0xFFFFFFFFu, 0xFFFFFFFFu);
    wr_le16(buf + SIG_OFF_ISVPRODID, (uint16_t)(isvprodid & 0xFFFFu));
    wr_le16(buf + SIG_OFF_ISVSVN, (uint16_t)(isvsvn & 0xFFFFu));
    return SGX_OK;
}

WASM_EXPORT int32_t sgx_sig_validate_header(const uint8_t *buf, uint32_t buf_len) {
    uint32_t date_bcd;
    uint32_t i;
    uint32_t vendor;

    if (!buf) {
        return SGX_ERR_NULL;
    }
    if (buf_len < SGX_SIGSTRUCT_SIZE) {
        return SGX_ERR_SIZE;
    }
    if (!mem_eq(buf + SIG_OFF_HEADER, SIG_HEADER_CONST, SIG_HEADER_SIZE)) {
        return SGX_ERR_HEADER;
    }
    if (!mem_eq(buf + SIG_OFF_HEADER2, SIG_HEADER2_CONST, SIG_HEADER_SIZE)) {
        return SGX_ERR_HEADER;
    }
    vendor = rd_le32(buf + SIG_OFF_VENDOR);
    if (vendor != SIG_VENDOR_NON_INTEL && vendor != SIG_VENDOR_INTEL) {
        return SGX_ERR_RANGE;
    }
    date_bcd = rd_le32(buf + SIG_OFF_DATE);
    for (i = 0u; i < 8u; i++) {
        if (!is_bcd_digit((date_bcd >> (i * 4u)) & 0xFu)) {
            return SGX_ERR_BCD_DATE;
        }
    }
    return SGX_OK;
}

WASM_EXPORT uint32_t sgx_sig_get_vendor(const uint8_t *buf) {
    return buf ? rd_le32(buf + SIG_OFF_VENDOR) : 0u;
}

WASM_EXPORT uint32_t sgx_sig_get_date(const uint8_t *buf) {
    return buf ? rd_le32(buf + SIG_OFF_DATE) : 0u;
}

WASM_EXPORT uint32_t sgx_sig_get_swdefined(const uint8_t *buf) {
    return buf ? rd_le32(buf + SIG_OFF_SWDEFINED) : 0u;
}

WASM_EXPORT uint32_t sgx_sig_get_exponent(const uint8_t *buf) {
    return buf ? rd_le32(buf + SIG_OFF_EXPONENT) : 0u;
}

WASM_EXPORT uint32_t sgx_sig_get_miscselect(const uint8_t *buf) {
    return buf ? rd_le32(buf + SIG_OFF_MISCSELECT) : 0u;
}

WASM_EXPORT uint32_t sgx_sig_get_attr_flags(const uint8_t *buf) {
    return buf ? rd_le32(buf + SIG_OFF_ATTR_FLAGS) : 0u;
}

WASM_EXPORT uint32_t sgx_sig_get_isvprodid(const uint8_t *buf) {
    return buf ? (uint32_t)rd_le16(buf + SIG_OFF_ISVPRODID) : 0u;
}

WASM_EXPORT uint32_t sgx_sig_get_isvsvn(const uint8_t *buf) {
    return buf ? (uint32_t)rd_le16(buf + SIG_OFF_ISVSVN) : 0u;
}

/* ---- SGX EREPORT / REPORTBODY helpers ---- */

WASM_EXPORT uint32_t sgx_reportbody_size_bytes(void) {
    return SGX_REPORTBODY_SIZE;
}

WASM_EXPORT uint32_t sgx_report_size_bytes(void) {
    return SGX_REPORT_SIZE;
}

WASM_EXPORT uint32_t sgx_report_cpusvn_offset(void) { return RPT_OFF_CPUSVN; }
WASM_EXPORT uint32_t sgx_report_miscselect_offset(void) { return RPT_OFF_MISCSELECT; }
WASM_EXPORT uint32_t sgx_report_attributes_offset(void) { return RPT_OFF_ATTR_FLAGS; }
WASM_EXPORT uint32_t sgx_report_mrenclave_offset(void) { return RPT_OFF_MRENCLAVE; }
WASM_EXPORT uint32_t sgx_report_mrsigner_offset(void) { return RPT_OFF_MRSIGNER; }
WASM_EXPORT uint32_t sgx_report_isvprodid_offset(void) { return RPT_OFF_ISVPRODID; }
WASM_EXPORT uint32_t sgx_report_isvsvn_offset(void) { return RPT_OFF_ISVSVN; }
WASM_EXPORT uint32_t sgx_report_reportdata_offset(void) { return RPT_OFF_REPORTDATA; }
WASM_EXPORT uint32_t sgx_report_keyid_offset(void) { return RPT_OFF_KEYID; }
WASM_EXPORT uint32_t sgx_report_mac_offset(void) { return RPT_OFF_MAC; }

WASM_EXPORT int32_t sgx_report_init(uint8_t *buf, uint32_t buf_len,
                                    uint32_t miscselect,
                                    uint32_t attr_flags,
                                    uint32_t attr_xfrm,
                                    uint32_t isvprodid,
                                    uint32_t isvsvn) {
    if (!buf) {
        return SGX_ERR_NULL;
    }
    if (buf_len < SGX_REPORT_SIZE) {
        return SGX_ERR_SIZE;
    }
    mem_zero(buf, SGX_REPORT_SIZE);
    wr_le32(buf + RPT_OFF_MISCSELECT, miscselect);
    wr_le64(buf + RPT_OFF_ATTR_FLAGS, attr_flags, 0u);
    wr_le64(buf + RPT_OFF_ATTR_XFRM, attr_xfrm, 0u);
    wr_le16(buf + RPT_OFF_ISVPRODID, (uint16_t)(isvprodid & 0xFFFFu));
    wr_le16(buf + RPT_OFF_ISVSVN, (uint16_t)(isvsvn & 0xFFFFu));
    return SGX_OK;
}

WASM_EXPORT int32_t sgx_report_set_bytes(uint8_t *buf, uint32_t buf_len,
                                         uint32_t field_off,
                                         const uint8_t *src, uint32_t len) {
    if (!buf || !src) {
        return SGX_ERR_NULL;
    }
    if (field_off > SGX_REPORT_SIZE || len > SGX_REPORT_SIZE - field_off ||
        buf_len < field_off + len) {
        return SGX_ERR_SIZE;
    }
    mem_copy(buf + field_off, src, len);
    return SGX_OK;
}

WASM_EXPORT uint32_t sgx_report_get_miscselect(const uint8_t *buf) {
    return buf ? rd_le32(buf + RPT_OFF_MISCSELECT) : 0u;
}

WASM_EXPORT uint32_t sgx_report_get_attr_flags(const uint8_t *buf) {
    return buf ? rd_le32(buf + RPT_OFF_ATTR_FLAGS) : 0u;
}

WASM_EXPORT uint32_t sgx_report_get_attr_xfrm(const uint8_t *buf) {
    return buf ? rd_le32(buf + RPT_OFF_ATTR_XFRM) : 0u;
}

WASM_EXPORT uint32_t sgx_report_get_isvprodid(const uint8_t *buf) {
    return buf ? (uint32_t)rd_le16(buf + RPT_OFF_ISVPRODID) : 0u;
}

WASM_EXPORT uint32_t sgx_report_get_isvsvn(const uint8_t *buf) {
    return buf ? (uint32_t)rd_le16(buf + RPT_OFF_ISVSVN) : 0u;
}

/* ---- TDX TDCALL / TDG.VP.VMCALL / TDCS / GPA helpers ---- */

WASM_EXPORT uint32_t tdx_tdcs_pages(void) { return TDX_TDCS_PAGES; }
WASM_EXPORT uint32_t tdx_tdcs_size_bytes(void) { return TDX_TDCS_SIZE; }

WASM_EXPORT uint32_t tdx_leaf_vp_vmcall(void) { return TDG_VP_VMCALL; }
WASM_EXPORT uint32_t tdx_leaf_vp_info(void) { return TDG_VP_INFO; }
WASM_EXPORT uint32_t tdx_leaf_vp_veinfo_get(void) { return TDG_VP_VEINFO_GET; }
WASM_EXPORT uint32_t tdx_leaf_mr_report(void) { return TDG_MR_REPORT; }
WASM_EXPORT uint32_t tdx_leaf_mem_page_accept(void) { return TDG_MEM_PAGE_ACCEPT; }
WASM_EXPORT uint32_t tdx_leaf_sys_rd(void) { return TDG_SYS_RD; }

WASM_EXPORT uint32_t tdx_is_valid_tdcall_leaf(uint32_t leaf) {
    if (leaf <= TDG_SYS_RDALL) {
        return 1u;
    }
    if (leaf == TDG_MEM_PAGE_ATTR_RD || leaf == TDG_MEM_PAGE_ATTR_WR) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t tdx_is_valid_vmcall_subleaf(uint32_t subleaf) {
    switch (subleaf) {
        case TDVMCALL_CPUID:
        case TDVMCALL_HALT:
        case TDVMCALL_IO:
        case TDVMCALL_RDMSR:
        case TDVMCALL_WRMSR:
        case TDVMCALL_MMIO:
        case TDVMCALL_PCONFIG:
        case TDVMCALL_MAP_GPA:
        case TDVMCALL_GET_QUOTE:
        case TDVMCALL_FATAL_ERROR:
        case TDVMCALL_SETUP_NOTIFY:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t tdx_status_classify(uint32_t status_hi) {
    if (status_hi == TDX_HI_SUCCESS) {
        return TDX_ST_CLASS_SUCCESS;
    }
    if ((status_hi & TDX_STATUS_BIT_ERROR) == 0u) {
        return TDX_ST_CLASS_WARNING;
    }
    if ((status_hi & TDX_STATUS_BIT_NON_RECOV) != 0u) {
        return TDX_ST_CLASS_FATAL;
    }
    return TDX_ST_CLASS_RECOVERABLE;
}

WASM_EXPORT uint32_t tdx_status_is_success(uint32_t status_hi) {
    return status_hi == TDX_HI_SUCCESS ? 1u : 0u;
}

WASM_EXPORT uint32_t tdx_status_is_fatal(uint32_t status_hi) {
    return ((status_hi & (TDX_STATUS_BIT_ERROR | TDX_STATUS_BIT_NON_RECOV)) ==
            (TDX_STATUS_BIT_ERROR | TDX_STATUS_BIT_NON_RECOV)) ? 1u : 0u;
}

WASM_EXPORT uint32_t tdx_status_is_busy(uint32_t status_hi) {
    return (status_hi == TDX_HI_OPERAND_BUSY ||
            status_hi == TDX_HI_OPERAND_BUSY_HOST) ? 1u : 0u;
}

WASM_EXPORT uint32_t tdx_status_code_id(uint32_t status_hi) {
    switch (status_hi) {
        case TDX_HI_SUCCESS:             return TDX_STATUS_ID_SUCCESS;
        case TDX_HI_OPERAND_INVALID:     return TDX_STATUS_ID_OPERAND_INVALID;
        case TDX_HI_OPERAND_ADDR_RANGE:  return TDX_STATUS_ID_OPERAND_RANGE;
        case TDX_HI_OPERAND_BUSY:
        case TDX_HI_OPERAND_BUSY_HOST:   return TDX_STATUS_ID_OPERAND_BUSY;
        case TDX_HI_NO_VALID_VE_INFO:    return TDX_STATUS_ID_NO_VE_INFO;
        case TDX_HI_INVALID_RESUMPTION:  return TDX_STATUS_ID_INVALID_RESUME;
        case TDX_HI_PAGE_ALREADY_ACCEPT: return TDX_STATUS_ID_ALREADY_ACCEPTED;
        case TDX_HI_PAGE_SIZE_MISMATCH:  return TDX_STATUS_ID_PAGE_MISMATCH;
        default:                         return TDX_STATUS_ID_UNKNOWN;
    }
}

WASM_EXPORT uint32_t tdx_gpa_shared_bit_pos(uint32_t gpaw) {
    if (gpaw == 48u) {
        return 47u;
    }
    if (gpaw == 52u) {
        return 51u;
    }
    return 0u;
}

WASM_EXPORT uint32_t tdx_gpa_shared_mask_hi(uint32_t gpaw) {
    if (gpaw == 48u) {
        return 1u << (47u - 32u); /* bit 15 */
    }
    if (gpaw == 52u) {
        return 1u << (51u - 32u); /* bit 19 */
    }
    return 0u;
}

WASM_EXPORT uint32_t tdx_gpa_is_shared(uint32_t gpa_hi, uint32_t gpaw) {
    uint32_t mask = tdx_gpa_shared_mask_hi(gpaw);
    if (mask == 0u) {
        return 0u;
    }
    return (gpa_hi & mask) != 0u ? 1u : 0u;
}

WASM_EXPORT uint32_t tdx_gpa_set_shared_hi(uint32_t gpa_hi, uint32_t gpaw) {
    uint32_t mask = tdx_gpa_shared_mask_hi(gpaw);
    return gpa_hi | mask;
}

WASM_EXPORT uint32_t tdx_gpa_clear_shared_hi(uint32_t gpa_hi, uint32_t gpaw) {
    uint32_t mask = tdx_gpa_shared_mask_hi(gpaw);
    return gpa_hi & ~mask;
}
