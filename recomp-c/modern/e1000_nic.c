/*
 * Standalone freestanding wasm32 Intel PRO/1000 (e1000 82540EM) codec.
 *
 * Implements core data structures and register codecs for PCI 8086:100E
 * (ported from src/dos/e1000.ts and Intel 82540EM SDM):
 *   - Legacy 16-byte RX descriptor encode, decode, writeback, and status/error decoders.
 *   - Legacy 16-byte TX descriptor encode, decode, DD mark, and cmd/status decoders.
 *   - MAC RAL/RAH register pack/unpack, exact-match filter, and MTA multicast hash.
 *   - CTRL, STATUS, ICR, IMS, RCTL, and TCTL register field decoders and helpers.
 *   - RDH/RDT/TDH/TDT descriptor ring wraparound, distance, threshold, and address math.
 *   - Ones-complement checksum fold/insert and EEPROM 0xBABA checksum helpers.
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit ABI parameters and outputs use uint8_t (BYTE), never signed char.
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

/* ---- Error codes ---- */

#define E1000_OK                        0
#define E1000_ERR_NULL                  (-1)
#define E1000_ERR_PARAM                 (-2)
#define E1000_ERR_SIZE                  (-3)
#define E1000_ERR_ALIGN                 (-4)
#define E1000_ERR_INDEX                 (-5)
#define E1000_ERR_FULL                  (-6)
#define E1000_ERR_EMPTY                 (-7)

/* ---- PCI identity & layout (82540EM) ---- */

#define E1000_VENDOR_ID                 0x8086u
#define E1000_DEVICE_ID                 0x100Eu
#define E1000_SUBSYSTEM_VENDOR_ID       0x1AF4u
#define E1000_SUBSYSTEM_ID              0x1100u
#define E1000_MMIO_SIZE                 0x20000u
#define E1000_IO_SIZE                   0x40u
#define E1000_DESC_SIZE                 16u
#define E1000_RING_LEN_MASK             0xFFF80u
#define E1000_RING_INDEX_MASK           0xFFFFu
#define E1000_RA_SLOTS                  16u
#define E1000_EEPROM_WORDS              64u
#define E1000_EEPROM_SUM_TARGET         0xBABAu

/* ---- Register byte offsets ---- */

#define E1000_REG_CTRL                  0x0000u
#define E1000_REG_STATUS                0x0008u
#define E1000_REG_EECD                  0x0010u
#define E1000_REG_EERD                  0x0014u
#define E1000_REG_MDIC                  0x0020u
#define E1000_REG_ICR                   0x00C0u
#define E1000_REG_ICS                   0x00C8u
#define E1000_REG_IMS                   0x00D0u
#define E1000_REG_IMC                   0x00D8u
#define E1000_REG_RCTL                  0x0100u
#define E1000_REG_TCTL                  0x0400u
#define E1000_REG_LEDCTL                0x0E00u
#define E1000_REG_PBA                   0x1000u
#define E1000_REG_RDBAL                 0x2800u
#define E1000_REG_RDBAH                 0x2804u
#define E1000_REG_RDLEN                 0x2808u
#define E1000_REG_RDH                   0x2810u
#define E1000_REG_RDT                   0x2818u
#define E1000_REG_TDBAL                 0x3800u
#define E1000_REG_TDBAH                 0x3804u
#define E1000_REG_TDLEN                 0x3808u
#define E1000_REG_TDH                   0x3810u
#define E1000_REG_TDT                   0x3818u
#define E1000_REG_MTA                   0x5200u
#define E1000_REG_RA                    0x5400u

/* ---- CTRL register bits (0x0000) ---- */

#define E1000_CTRL_FD                   (1u << 0)
#define E1000_CTRL_LRST                 (1u << 3)
#define E1000_CTRL_ASDE                 (1u << 5)
#define E1000_CTRL_SLU                  (1u << 6)
#define E1000_CTRL_ILOS                 (1u << 7)
#define E1000_CTRL_SPEED_SHIFT          8u
#define E1000_CTRL_SPEED_MASK           (3u << 8)
#define E1000_CTRL_FRCSPD               (1u << 11)
#define E1000_CTRL_FRCDPX               (1u << 12)
#define E1000_CTRL_SWDPIN_SHIFT         18u
#define E1000_CTRL_SWDPIN_MASK          (0xFu << 18)
#define E1000_CTRL_RST                  (1u << 26)
#define E1000_CTRL_RFCE                 (1u << 27)
#define E1000_CTRL_TFCE                 (1u << 28)
#define E1000_CTRL_VME                  (1u << 30)
#define E1000_CTRL_PHY_RST              (1u << 31)

/* ---- STATUS register bits (0x0008) ---- */

#define E1000_STATUS_FD                 (1u << 0)
#define E1000_STATUS_LU                 (1u << 1)
#define E1000_STATUS_FUNC_ID_SHIFT      2u
#define E1000_STATUS_FUNC_ID_MASK       (3u << 2)
#define E1000_STATUS_TXOFF              (1u << 4)
#define E1000_STATUS_TBIMODE            (1u << 5)
#define E1000_STATUS_SPEED_SHIFT        6u
#define E1000_STATUS_SPEED_MASK         (3u << 6)
#define E1000_STATUS_ASDV_SHIFT         8u
#define E1000_STATUS_ASDV_MASK          (3u << 8)
#define E1000_STATUS_PHYRA              (1u << 10)
#define E1000_STATUS_GIO_MASTER_EN      (1u << 19)
#define E1000_STATUS_LINK_UP_DEFAULT    0x80080783u

/* ---- ICR / ICS / IMS / IMC interrupt cause bits ---- */

#define E1000_ICR_TXDW                  (1u << 0)
#define E1000_ICR_TXQE                  (1u << 1)
#define E1000_ICR_LSC                   (1u << 2)
#define E1000_ICR_RXSEQ                 (1u << 3)
#define E1000_ICR_RXDMT0                (1u << 4)
#define E1000_ICR_RXO                   (1u << 6)
#define E1000_ICR_RXT0                  (1u << 7)
#define E1000_ICR_MDAC                  (1u << 9)
#define E1000_ICR_RXCFG                 (1u << 10)
#define E1000_ICR_PHYINT                (1u << 12)
#define E1000_ICR_GPI_SDP6              (1u << 13)
#define E1000_ICR_GPI_SDP7              (1u << 14)
#define E1000_ICR_TXD_LOW               (1u << 15)
#define E1000_ICR_SRPD                  (1u << 16)
#define E1000_ICR_KNOWN_MASK            0x0001F6DFu

/* ---- RCTL register bits (0x0100) ---- */

#define E1000_RCTL_EN                   (1u << 1)
#define E1000_RCTL_SBP                  (1u << 2)
#define E1000_RCTL_UPE                  (1u << 3)
#define E1000_RCTL_MPE                  (1u << 4)
#define E1000_RCTL_LPE                  (1u << 5)
#define E1000_RCTL_LBM_SHIFT            6u
#define E1000_RCTL_LBM_MASK             (3u << 6)
#define E1000_RCTL_RDMTS_SHIFT          8u
#define E1000_RCTL_RDMTS_MASK           (3u << 8)
#define E1000_RCTL_MO_SHIFT             12u
#define E1000_RCTL_MO_MASK              (3u << 12)
#define E1000_RCTL_BAM                  (1u << 15)
#define E1000_RCTL_BSIZE_SHIFT          16u
#define E1000_RCTL_BSIZE_MASK           (3u << 16)
#define E1000_RCTL_VFE                  (1u << 18)
#define E1000_RCTL_CFIEN                (1u << 19)
#define E1000_RCTL_CFI                  (1u << 20)
#define E1000_RCTL_DPF                  (1u << 22)
#define E1000_RCTL_PMCF                 (1u << 23)
#define E1000_RCTL_BSEX                 (1u << 25)
#define E1000_RCTL_SECRC                (1u << 26)

/* ---- TCTL register bits (0x0400) ---- */

#define E1000_TCTL_EN                   (1u << 1)
#define E1000_TCTL_PSP                  (1u << 3)
#define E1000_TCTL_CT_SHIFT             4u
#define E1000_TCTL_CT_MASK              (0xFFu << 4)
#define E1000_TCTL_COLD_SHIFT           12u
#define E1000_TCTL_COLD_MASK            (0x3FFu << 12)
#define E1000_TCTL_SWXOFF               (1u << 22)
#define E1000_TCTL_RTLC                 (1u << 24)
#define E1000_TCTL_NRTU                 (1u << 25)

/* ---- RAH register bits ---- */

#define E1000_RAH_HI_MASK               0x0000FFFFu
#define E1000_RAH_AS_SHIFT              16u
#define E1000_RAH_AS_MASK               (3u << 16)
#define E1000_RAH_AV                    0x80000000u

/* ---- Legacy RX descriptor status & error bits ---- */

#define E1000_RXD_STA_DD                0x01u
#define E1000_RXD_STA_EOP               0x02u
#define E1000_RXD_STA_IXSM              0x04u
#define E1000_RXD_STA_VP                0x08u
#define E1000_RXD_STA_TCPCS             0x20u
#define E1000_RXD_STA_IPCS              0x40u
#define E1000_RXD_STA_PIF               0x80u

#define E1000_RXD_ERR_CE                0x01u
#define E1000_RXD_ERR_SE                0x02u
#define E1000_RXD_ERR_SEQ               0x04u
#define E1000_RXD_ERR_CXE               0x10u
#define E1000_RXD_ERR_TCPE              0x20u
#define E1000_RXD_ERR_IPE               0x40u
#define E1000_RXD_ERR_RXE               0x80u

/* ---- Legacy TX descriptor command & status bits ---- */

#define E1000_TXD_CMD_EOP               0x01u
#define E1000_TXD_CMD_IFCS              0x02u
#define E1000_TXD_CMD_IC                0x04u
#define E1000_TXD_CMD_RS                0x08u
#define E1000_TXD_CMD_RPS               0x10u
#define E1000_TXD_CMD_DEXT              0x20u
#define E1000_TXD_CMD_VLE               0x40u
#define E1000_TXD_CMD_IDE               0x80u

#define E1000_TXD_STA_DD                0x01u
#define E1000_TXD_STA_EC                0x02u
#define E1000_TXD_STA_LC                0x04u
#define E1000_TXD_STA_TU                0x08u

/* ---- Static scratch buffer (no stack allocation) ---- */

#define E1000_SCRATCH_SIZE              2048u
static BYTE g_scratch[E1000_SCRATCH_SIZE];

/* ---- Freestanding helpers (no libc imports) ---- */

INTERNAL WORD rd16le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd32le(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL void wr16le(BYTE *p, WORD v) {
    volatile BYTE *vp = (volatile BYTE *)p;
    vp[0] = (BYTE)(v & 0xFFu);
    vp[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr32le(BYTE *p, DWORD v) {
    volatile BYTE *vp = (volatile BYTE *)p;
    vp[0] = (BYTE)(v & 0xFFu);
    vp[1] = (BYTE)((v >> 8) & 0xFFu);
    vp[2] = (BYTE)((v >> 16) & 0xFFu);
    vp[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL DWORD speed_code_to_mbps(DWORD code) {
    switch (code & 3u) {
        case 0u: return 10u;
        case 1u: return 100u;
        case 2u: return 1000u;
        default: return 0u;
    }
}

/* ---- Module metadata & scratch access ---- */

WASM_EXPORT DWORD e1000_version(void) {
    return 0x00010000u;
}

WASM_EXPORT DWORD e1000_vendor_device_id(void) {
    return (E1000_DEVICE_ID << 16) | E1000_VENDOR_ID;
}

WASM_EXPORT DWORD e1000_subsystem_id(void) {
    return (E1000_SUBSYSTEM_ID << 16) | E1000_SUBSYSTEM_VENDOR_ID;
}

WASM_EXPORT BYTE *e1000_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD e1000_get_scratch_size(void) {
    return E1000_SCRATCH_SIZE;
}

/* ---- Legacy 16-byte RX descriptor codec ----
 *
 * Layout (Intel 82540EM Section 3.2.3):
 *   0..7   addr (64-bit LE physical buffer address)
 *   8..9   length (16-bit LE)
 *   10..11 checksum (16-bit LE)
 *   12     status (DD, EOP, IXSM, VP, TCPCS, IPCS, PIF)
 *   13     errors (CE, SE, SEQ, CXE, TCPE, IPE, RXE)
 *   14..15 special (16-bit LE, VLAN tag)
 */

WASM_EXPORT INT32 e1000_rxd_encode(
    BYTE *out16,
    DWORD addr_lo,
    DWORD addr_hi,
    WORD length,
    WORD checksum,
    BYTE status,
    BYTE errors,
    WORD special
) {
    if (!out16) return E1000_ERR_NULL;
    wr32le(out16 + 0, addr_lo);
    wr32le(out16 + 4, addr_hi);
    wr16le(out16 + 8, length);
    wr16le(out16 + 10, checksum);
    out16[12] = status;
    out16[13] = errors;
    wr16le(out16 + 14, special);
    return E1000_OK;
}

WASM_EXPORT INT32 e1000_rxd_encode_wb(
    BYTE *out8,
    WORD length,
    WORD checksum,
    BYTE status,
    BYTE errors,
    WORD special
) {
    if (!out8) return E1000_ERR_NULL;
    wr16le(out8 + 0, length);
    wr16le(out8 + 2, checksum);
    out8[4] = status;
    out8[5] = errors;
    wr16le(out8 + 6, special);
    return E1000_OK;
}

/*
 * Decode 16-byte RX descriptor into output DWORD array (7 entries):
 *   [0] addr_lo
 *   [1] addr_hi
 *   [2] length
 *   [3] checksum
 *   [4] status
 *   [5] errors
 *   [6] special
 */
WASM_EXPORT INT32 e1000_rxd_decode(const BYTE *in16, DWORD *out7) {
    if (!in16 || !out7) return E1000_ERR_NULL;
    out7[0] = rd32le(in16 + 0);
    out7[1] = rd32le(in16 + 4);
    out7[2] = (DWORD)rd16le(in16 + 8);
    out7[3] = (DWORD)rd16le(in16 + 10);
    out7[4] = (DWORD)in16[12];
    out7[5] = (DWORD)in16[13];
    out7[6] = (DWORD)rd16le(in16 + 14);
    return E1000_OK;
}

WASM_EXPORT DWORD e1000_rxd_get_addr_lo(const BYTE *in16) {
    return in16 ? rd32le(in16 + 0) : 0u;
}

WASM_EXPORT DWORD e1000_rxd_get_addr_hi(const BYTE *in16) {
    return in16 ? rd32le(in16 + 4) : 0u;
}

WASM_EXPORT WORD e1000_rxd_get_length(const BYTE *in16) {
    return in16 ? rd16le(in16 + 8) : 0u;
}

WASM_EXPORT WORD e1000_rxd_get_checksum(const BYTE *in16) {
    return in16 ? rd16le(in16 + 10) : 0u;
}

WASM_EXPORT BYTE e1000_rxd_get_status(const BYTE *in16) {
    return in16 ? in16[12] : 0u;
}

WASM_EXPORT BYTE e1000_rxd_get_errors(const BYTE *in16) {
    return in16 ? in16[13] : 0u;
}

WASM_EXPORT WORD e1000_rxd_get_special(const BYTE *in16) {
    return in16 ? rd16le(in16 + 14) : 0u;
}

WASM_EXPORT BYTE e1000_rxd_build_status(
    BYTE dd,
    BYTE eop,
    BYTE ixsm,
    BYTE vp,
    BYTE tcpcs,
    BYTE ipcs,
    BYTE pif
) {
    BYTE s = 0u;
    if (dd)    s |= E1000_RXD_STA_DD;
    if (eop)   s |= E1000_RXD_STA_EOP;
    if (ixsm)  s |= E1000_RXD_STA_IXSM;
    if (vp)    s |= E1000_RXD_STA_VP;
    if (tcpcs) s |= E1000_RXD_STA_TCPCS;
    if (ipcs)  s |= E1000_RXD_STA_IPCS;
    if (pif)   s |= E1000_RXD_STA_PIF;
    return s;
}

/*
 * Decode RX status byte into 7 flags (out7):
 *   [0] DD, [1] EOP, [2] IXSM, [3] VP, [4] TCPCS, [5] IPCS, [6] PIF
 */
WASM_EXPORT INT32 e1000_rxd_decode_status(BYTE status, DWORD *out7) {
    if (!out7) return E1000_ERR_NULL;
    out7[0] = (status & E1000_RXD_STA_DD) ? 1u : 0u;
    out7[1] = (status & E1000_RXD_STA_EOP) ? 1u : 0u;
    out7[2] = (status & E1000_RXD_STA_IXSM) ? 1u : 0u;
    out7[3] = (status & E1000_RXD_STA_VP) ? 1u : 0u;
    out7[4] = (status & E1000_RXD_STA_TCPCS) ? 1u : 0u;
    out7[5] = (status & E1000_RXD_STA_IPCS) ? 1u : 0u;
    out7[6] = (status & E1000_RXD_STA_PIF) ? 1u : 0u;
    return E1000_OK;
}

/*
 * Decode RX errors byte into 7 flags (out7):
 *   [0] CE, [1] SE, [2] SEQ, [3] CXE, [4] TCPE, [5] IPE, [6] RXE
 */
WASM_EXPORT INT32 e1000_rxd_decode_errors(BYTE errors, DWORD *out7) {
    if (!out7) return E1000_ERR_NULL;
    out7[0] = (errors & E1000_RXD_ERR_CE) ? 1u : 0u;
    out7[1] = (errors & E1000_RXD_ERR_SE) ? 1u : 0u;
    out7[2] = (errors & E1000_RXD_ERR_SEQ) ? 1u : 0u;
    out7[3] = (errors & E1000_RXD_ERR_CXE) ? 1u : 0u;
    out7[4] = (errors & E1000_RXD_ERR_TCPE) ? 1u : 0u;
    out7[5] = (errors & E1000_RXD_ERR_IPE) ? 1u : 0u;
    out7[6] = (errors & E1000_RXD_ERR_RXE) ? 1u : 0u;
    return E1000_OK;
}

/* ---- Legacy 16-byte TX descriptor codec ----
 *
 * Layout (Intel 82540EM Section 3.3.3):
 *   0..7   addr (64-bit LE physical buffer address)
 *   8..9   length (16-bit LE)
 *   10     cso (checksum offset)
 *   11     cmd (EOP, IFCS, IC, RS, RPS, DEXT, VLE, IDE)
 *   12     status (DD, EC, LC, TU)
 *   13     css (checksum start)
 *   14..15 special (16-bit LE, VLAN tag)
 */

WASM_EXPORT INT32 e1000_txd_encode(
    BYTE *out16,
    DWORD addr_lo,
    DWORD addr_hi,
    WORD length,
    BYTE cso,
    BYTE cmd,
    BYTE status,
    BYTE css,
    WORD special
) {
    if (!out16) return E1000_ERR_NULL;
    wr32le(out16 + 0, addr_lo);
    wr32le(out16 + 4, addr_hi);
    wr16le(out16 + 8, length);
    out16[10] = cso;
    out16[11] = cmd;
    out16[12] = status;
    out16[13] = css;
    wr16le(out16 + 14, special);
    return E1000_OK;
}

/*
 * Decode 16-byte TX descriptor into output DWORD array (8 entries):
 *   [0] addr_lo
 *   [1] addr_hi
 *   [2] length
 *   [3] cso
 *   [4] cmd
 *   [5] status
 *   [6] css
 *   [7] special
 */
WASM_EXPORT INT32 e1000_txd_decode(const BYTE *in16, DWORD *out8) {
    if (!in16 || !out8) return E1000_ERR_NULL;
    out8[0] = rd32le(in16 + 0);
    out8[1] = rd32le(in16 + 4);
    out8[2] = (DWORD)rd16le(in16 + 8);
    out8[3] = (DWORD)in16[10];
    out8[4] = (DWORD)in16[11];
    out8[5] = (DWORD)in16[12];
    out8[6] = (DWORD)in16[13];
    out8[7] = (DWORD)rd16le(in16 + 14);
    return E1000_OK;
}

WASM_EXPORT INT32 e1000_txd_mark_dd(BYTE *desc16) {
    if (!desc16) return E1000_ERR_NULL;
    desc16[12] |= E1000_TXD_STA_DD;
    return E1000_OK;
}

WASM_EXPORT DWORD e1000_txd_get_addr_lo(const BYTE *in16) {
    return in16 ? rd32le(in16 + 0) : 0u;
}

WASM_EXPORT DWORD e1000_txd_get_addr_hi(const BYTE *in16) {
    return in16 ? rd32le(in16 + 4) : 0u;
}

WASM_EXPORT WORD e1000_txd_get_length(const BYTE *in16) {
    return in16 ? rd16le(in16 + 8) : 0u;
}

WASM_EXPORT BYTE e1000_txd_get_cso(const BYTE *in16) {
    return in16 ? in16[10] : 0u;
}

WASM_EXPORT BYTE e1000_txd_get_cmd(const BYTE *in16) {
    return in16 ? in16[11] : 0u;
}

WASM_EXPORT BYTE e1000_txd_get_status(const BYTE *in16) {
    return in16 ? in16[12] : 0u;
}

WASM_EXPORT BYTE e1000_txd_get_css(const BYTE *in16) {
    return in16 ? in16[13] : 0u;
}

WASM_EXPORT WORD e1000_txd_get_special(const BYTE *in16) {
    return in16 ? rd16le(in16 + 14) : 0u;
}

WASM_EXPORT DWORD e1000_txd_is_extended(BYTE cmd) {
    return (cmd & E1000_TXD_CMD_DEXT) ? 1u : 0u;
}

WASM_EXPORT DWORD e1000_txd_needs_rs(BYTE cmd) {
    return (cmd & (E1000_TXD_CMD_RS | E1000_TXD_CMD_RPS)) ? 1u : 0u;
}

WASM_EXPORT BYTE e1000_txd_build_cmd(
    BYTE eop,
    BYTE ifcs,
    BYTE ic,
    BYTE rs,
    BYTE rps,
    BYTE dext,
    BYTE vle,
    BYTE ide
) {
    BYTE c = 0u;
    if (eop)  c |= E1000_TXD_CMD_EOP;
    if (ifcs) c |= E1000_TXD_CMD_IFCS;
    if (ic)   c |= E1000_TXD_CMD_IC;
    if (rs)   c |= E1000_TXD_CMD_RS;
    if (rps)  c |= E1000_TXD_CMD_RPS;
    if (dext) c |= E1000_TXD_CMD_DEXT;
    if (vle)  c |= E1000_TXD_CMD_VLE;
    if (ide)  c |= E1000_TXD_CMD_IDE;
    return c;
}

/*
 * Decode TX cmd byte into 8 flags (out8):
 *   [0] EOP, [1] IFCS, [2] IC, [3] RS, [4] RPS, [5] DEXT, [6] VLE, [7] IDE
 */
WASM_EXPORT INT32 e1000_txd_decode_cmd(BYTE cmd, DWORD *out8) {
    if (!out8) return E1000_ERR_NULL;
    out8[0] = (cmd & E1000_TXD_CMD_EOP) ? 1u : 0u;
    out8[1] = (cmd & E1000_TXD_CMD_IFCS) ? 1u : 0u;
    out8[2] = (cmd & E1000_TXD_CMD_IC) ? 1u : 0u;
    out8[3] = (cmd & E1000_TXD_CMD_RS) ? 1u : 0u;
    out8[4] = (cmd & E1000_TXD_CMD_RPS) ? 1u : 0u;
    out8[5] = (cmd & E1000_TXD_CMD_DEXT) ? 1u : 0u;
    out8[6] = (cmd & E1000_TXD_CMD_VLE) ? 1u : 0u;
    out8[7] = (cmd & E1000_TXD_CMD_IDE) ? 1u : 0u;
    return E1000_OK;
}

/*
 * Decode TX status byte into 4 flags (out4):
 *   [0] DD, [1] EC, [2] LC, [3] TU
 */
WASM_EXPORT INT32 e1000_txd_decode_status(BYTE status, DWORD *out4) {
    if (!out4) return E1000_ERR_NULL;
    out4[0] = (status & E1000_TXD_STA_DD) ? 1u : 0u;
    out4[1] = (status & E1000_TXD_STA_EC) ? 1u : 0u;
    out4[2] = (status & E1000_TXD_STA_LC) ? 1u : 0u;
    out4[3] = (status & E1000_TXD_STA_TU) ? 1u : 0u;
    return E1000_OK;
}

/* ---- MAC RAL/RAH pack/unpack & address filtering ---- */

WASM_EXPORT DWORD e1000_mac_pack_ral(const BYTE *mac6) {
    if (!mac6) return 0u;
    return (DWORD)mac6[0]
         | ((DWORD)mac6[1] << 8)
         | ((DWORD)mac6[2] << 16)
         | ((DWORD)mac6[3] << 24);
}

WASM_EXPORT DWORD e1000_mac_pack_rah(const BYTE *mac6, BYTE as_sel, BYTE av) {
    DWORD rah;
    if (!mac6) return 0u;
    rah = (DWORD)mac6[4] | ((DWORD)mac6[5] << 8);
    rah |= ((DWORD)(as_sel & 3u) << E1000_RAH_AS_SHIFT);
    if (av) rah |= E1000_RAH_AV;
    return rah;
}

WASM_EXPORT INT32 e1000_mac_pack(const BYTE *mac6, BYTE as_sel, BYTE av, DWORD *out_ral_rah2) {
    if (!mac6 || !out_ral_rah2) return E1000_ERR_NULL;
    out_ral_rah2[0] = e1000_mac_pack_ral(mac6);
    out_ral_rah2[1] = e1000_mac_pack_rah(mac6, as_sel, av);
    return E1000_OK;
}

/*
 * Unpack RAL/RAH pair into 6-byte MAC and optional meta2 ([0] as_sel, [1] av).
 */
WASM_EXPORT INT32 e1000_mac_unpack(DWORD ral, DWORD rah, BYTE *out_mac6, DWORD *out_meta2) {
    if (!out_mac6) return E1000_ERR_NULL;
    out_mac6[0] = (BYTE)(ral & 0xFFu);
    out_mac6[1] = (BYTE)((ral >> 8) & 0xFFu);
    out_mac6[2] = (BYTE)((ral >> 16) & 0xFFu);
    out_mac6[3] = (BYTE)((ral >> 24) & 0xFFu);
    out_mac6[4] = (BYTE)(rah & 0xFFu);
    out_mac6[5] = (BYTE)((rah >> 8) & 0xFFu);
    if (out_meta2) {
        out_meta2[0] = (rah & E1000_RAH_AS_MASK) >> E1000_RAH_AS_SHIFT;
        out_meta2[1] = (rah & E1000_RAH_AV) ? 1u : 0u;
    }
    return E1000_OK;
}

WASM_EXPORT DWORD e1000_mac_matches_ra(const BYTE *mac6, DWORD ral, DWORD rah) {
    if (!mac6) return 0u;
    if ((rah & E1000_RAH_AV) == 0u) return 0u;
    return (e1000_mac_pack_ral(mac6) == ral &&
            ((DWORD)mac6[4] | ((DWORD)mac6[5] << 8)) == (rah & E1000_RAH_HI_MASK)) ? 1u : 0u;
}

WASM_EXPORT DWORD e1000_mac_is_multicast(const BYTE *mac6) {
    if (!mac6) return 0u;
    return (mac6[0] & 1u) ? 1u : 0u;
}

WASM_EXPORT DWORD e1000_mac_is_broadcast(const BYTE *mac6) {
    if (!mac6) return 0u;
    return (mac6[0] == 0xFFu && mac6[1] == 0xFFu && mac6[2] == 0xFFu &&
            mac6[3] == 0xFFu && mac6[4] == 0xFFu && mac6[5] == 0xFFu) ? 1u : 0u;
}

/*
 * Multicast Table Array (MTA) hash index (0..4095) from RCTL.MO bits 13:12.
 * Matches src/dos/e1000.ts: shift = [4, 3, 2, 0][(rctl >> 12) & 3].
 */
WASM_EXPORT DWORD e1000_mta_hash(const BYTE *mac6, DWORD rctl) {
    DWORD mo;
    DWORD shift;
    DWORD raw;
    if (!mac6) return 0u;
    mo = (rctl & E1000_RCTL_MO_MASK) >> E1000_RCTL_MO_SHIFT;
    shift = (mo == 0u) ? 4u : (mo == 1u) ? 3u : (mo == 2u) ? 2u : 0u;
    raw = ((DWORD)mac6[5] << 8) | (DWORD)mac6[4];
    return (raw >> shift) & 0xFFFu;
}

/* ---- Register field decoders ---- */

/*
 * CTRL (0x0000) decoder into 14 fields (out14):
 *   [0]  FD (full duplex)
 *   [1]  LRST (link reset)
 *   [2]  ASDE (auto-speed detection enable)
 *   [3]  SLU (set link up)
 *   [4]  ILOS (invert loss-of-signal)
 *   [5]  SPEED code (0=10, 1=100, 2=1000)
 *   [6]  SPEED Mbps (10, 100, 1000, or 0)
 *   [7]  FRCSPD (force speed)
 *   [8]  FRCDPX (force duplex)
 *   [9]  SWDPIN (4-bit software-definable pins)
 *   [10] RST (device reset)
 *   [11] RFCE (RX flow control enable)
 *   [12] TFCE (TX flow control enable)
 *   [13] PHY_RST (bit 31) | (VME bit 30 << 1)
 */
WASM_EXPORT INT32 e1000_decode_ctrl(DWORD ctrl, DWORD *out14) {
    DWORD spd;
    if (!out14) return E1000_ERR_NULL;
    spd = (ctrl & E1000_CTRL_SPEED_MASK) >> E1000_CTRL_SPEED_SHIFT;
    out14[0]  = (ctrl & E1000_CTRL_FD) ? 1u : 0u;
    out14[1]  = (ctrl & E1000_CTRL_LRST) ? 1u : 0u;
    out14[2]  = (ctrl & E1000_CTRL_ASDE) ? 1u : 0u;
    out14[3]  = (ctrl & E1000_CTRL_SLU) ? 1u : 0u;
    out14[4]  = (ctrl & E1000_CTRL_ILOS) ? 1u : 0u;
    out14[5]  = spd;
    out14[6]  = speed_code_to_mbps(spd);
    out14[7]  = (ctrl & E1000_CTRL_FRCSPD) ? 1u : 0u;
    out14[8]  = (ctrl & E1000_CTRL_FRCDPX) ? 1u : 0u;
    out14[9]  = (ctrl & E1000_CTRL_SWDPIN_MASK) >> E1000_CTRL_SWDPIN_SHIFT;
    out14[10] = (ctrl & E1000_CTRL_RST) ? 1u : 0u;
    out14[11] = (ctrl & E1000_CTRL_RFCE) ? 1u : 0u;
    out14[12] = (ctrl & E1000_CTRL_TFCE) ? 1u : 0u;
    out14[13] = ((ctrl & E1000_CTRL_PHY_RST) ? 1u : 0u)
              | ((ctrl & E1000_CTRL_VME) ? 2u : 0u);
    return E1000_OK;
}

/*
 * STATUS (0x0008) decoder into 10 fields (out10):
 *   [0] FD
 *   [1] LU (link up)
 *   [2] FUNC_ID
 *   [3] TXOFF
 *   [4] TBIMODE
 *   [5] SPEED code
 *   [6] SPEED Mbps
 *   [7] ASDV (auto-speed detection value)
 *   [8] PHYRA (PHY reset asserted)
 *   [9] GIO_MASTER_EN
 */
WASM_EXPORT INT32 e1000_decode_status(DWORD status, DWORD *out10) {
    DWORD spd;
    if (!out10) return E1000_ERR_NULL;
    spd = (status & E1000_STATUS_SPEED_MASK) >> E1000_STATUS_SPEED_SHIFT;
    out10[0] = (status & E1000_STATUS_FD) ? 1u : 0u;
    out10[1] = (status & E1000_STATUS_LU) ? 1u : 0u;
    out10[2] = (status & E1000_STATUS_FUNC_ID_MASK) >> E1000_STATUS_FUNC_ID_SHIFT;
    out10[3] = (status & E1000_STATUS_TXOFF) ? 1u : 0u;
    out10[4] = (status & E1000_STATUS_TBIMODE) ? 1u : 0u;
    out10[5] = spd;
    out10[6] = speed_code_to_mbps(spd);
    out10[7] = (status & E1000_STATUS_ASDV_MASK) >> E1000_STATUS_ASDV_SHIFT;
    out10[8] = (status & E1000_STATUS_PHYRA) ? 1u : 0u;
    out10[9] = (status & E1000_STATUS_GIO_MASTER_EN) ? 1u : 0u;
    return E1000_OK;
}

/*
 * ICR / IMS decoder into 14 cause flags (out14):
 *   [0]  TXDW
 *   [1]  TXQE
 *   [2]  LSC
 *   [3]  RXSEQ
 *   [4]  RXDMT0
 *   [5]  RXO
 *   [6]  RXT0
 *   [7]  MDAC
 *   [8]  RXCFG
 *   [9]  PHYINT
 *   [10] GPI_SDP6
 *   [11] GPI_SDP7
 *   [12] TXD_LOW
 *   [13] SRPD
 */
WASM_EXPORT INT32 e1000_decode_icr_ims(DWORD mask, DWORD *out14) {
    if (!out14) return E1000_ERR_NULL;
    out14[0]  = (mask & E1000_ICR_TXDW) ? 1u : 0u;
    out14[1]  = (mask & E1000_ICR_TXQE) ? 1u : 0u;
    out14[2]  = (mask & E1000_ICR_LSC) ? 1u : 0u;
    out14[3]  = (mask & E1000_ICR_RXSEQ) ? 1u : 0u;
    out14[4]  = (mask & E1000_ICR_RXDMT0) ? 1u : 0u;
    out14[5]  = (mask & E1000_ICR_RXO) ? 1u : 0u;
    out14[6]  = (mask & E1000_ICR_RXT0) ? 1u : 0u;
    out14[7]  = (mask & E1000_ICR_MDAC) ? 1u : 0u;
    out14[8]  = (mask & E1000_ICR_RXCFG) ? 1u : 0u;
    out14[9]  = (mask & E1000_ICR_PHYINT) ? 1u : 0u;
    out14[10] = (mask & E1000_ICR_GPI_SDP6) ? 1u : 0u;
    out14[11] = (mask & E1000_ICR_GPI_SDP7) ? 1u : 0u;
    out14[12] = (mask & E1000_ICR_TXD_LOW) ? 1u : 0u;
    out14[13] = (mask & E1000_ICR_SRPD) ? 1u : 0u;
    return E1000_OK;
}

WASM_EXPORT DWORD e1000_irq_pending(DWORD icr, DWORD ims) {
    return (icr & ims) ? 1u : 0u;
}

WASM_EXPORT DWORD e1000_icr_w1c(DWORD icr, DWORD clear_bits) {
    return icr & ~clear_bits;
}

WASM_EXPORT DWORD e1000_ims_apply(DWORD ims, DWORD set_bits, DWORD clear_bits) {
    return (ims | set_bits) & ~clear_bits;
}

WASM_EXPORT DWORD e1000_rctl_buf_size(DWORD rctl) {
    DWORD bsize = (rctl & E1000_RCTL_BSIZE_MASK) >> E1000_RCTL_BSIZE_SHIFT;
    if (rctl & E1000_RCTL_BSEX) {
        switch (bsize) {
            case 1u: return 16384u;
            case 2u: return 8192u;
            case 3u: return 4096u;
            default: return 2048u;
        }
    }
    switch (bsize) {
        case 0u: return 2048u;
        case 1u: return 1024u;
        case 2u: return 512u;
        default: return 256u;
    }
}

/*
 * RCTL (0x0100) decoder into 16 fields (out16):
 *   [0]  EN
 *   [1]  SBP
 *   [2]  UPE
 *   [3]  MPE
 *   [4]  LPE
 *   [5]  LBM (loopback mode 0..3)
 *   [6]  RDMTS (0=1/2, 1=1/4, 2=1/8)
 *   [7]  MO (multicast offset 0..3)
 *   [8]  BAM (broadcast accept mode)
 *   [9]  BSIZE (raw 0..3)
 *   [10] BSEX (buffer size extension)
 *   [11] buffer_bytes (decoded bytes)
 *   [12] VFE (VLAN filter enable)
 *   [13] DPF (discard pause frames)
 *   [14] PMCF (pass MAC control frames)
 *   [15] SECRC (strip Ethernet CRC)
 */
WASM_EXPORT INT32 e1000_decode_rctl(DWORD rctl, DWORD *out16) {
    if (!out16) return E1000_ERR_NULL;
    out16[0]  = (rctl & E1000_RCTL_EN) ? 1u : 0u;
    out16[1]  = (rctl & E1000_RCTL_SBP) ? 1u : 0u;
    out16[2]  = (rctl & E1000_RCTL_UPE) ? 1u : 0u;
    out16[3]  = (rctl & E1000_RCTL_MPE) ? 1u : 0u;
    out16[4]  = (rctl & E1000_RCTL_LPE) ? 1u : 0u;
    out16[5]  = (rctl & E1000_RCTL_LBM_MASK) >> E1000_RCTL_LBM_SHIFT;
    out16[6]  = (rctl & E1000_RCTL_RDMTS_MASK) >> E1000_RCTL_RDMTS_SHIFT;
    out16[7]  = (rctl & E1000_RCTL_MO_MASK) >> E1000_RCTL_MO_SHIFT;
    out16[8]  = (rctl & E1000_RCTL_BAM) ? 1u : 0u;
    out16[9]  = (rctl & E1000_RCTL_BSIZE_MASK) >> E1000_RCTL_BSIZE_SHIFT;
    out16[10] = (rctl & E1000_RCTL_BSEX) ? 1u : 0u;
    out16[11] = e1000_rctl_buf_size(rctl);
    out16[12] = (rctl & E1000_RCTL_VFE) ? 1u : 0u;
    out16[13] = (rctl & E1000_RCTL_DPF) ? 1u : 0u;
    out16[14] = (rctl & E1000_RCTL_PMCF) ? 1u : 0u;
    out16[15] = (rctl & E1000_RCTL_SECRC) ? 1u : 0u;
    return E1000_OK;
}

/*
 * TCTL (0x0400) decoder into 7 fields (out7):
 *   [0] EN
 *   [1] PSP (pad short packets)
 *   [2] CT (collision threshold)
 *   [3] COLD (collision distance)
 *   [4] SWXOFF (software XOFF transmit)
 *   [5] RTLC (re-transmit on late collision)
 *   [6] NRTU (no re-transmit on underrun)
 */
WASM_EXPORT INT32 e1000_decode_tctl(DWORD tctl, DWORD *out7) {
    if (!out7) return E1000_ERR_NULL;
    out7[0] = (tctl & E1000_TCTL_EN) ? 1u : 0u;
    out7[1] = (tctl & E1000_TCTL_PSP) ? 1u : 0u;
    out7[2] = (tctl & E1000_TCTL_CT_MASK) >> E1000_TCTL_CT_SHIFT;
    out7[3] = (tctl & E1000_TCTL_COLD_MASK) >> E1000_TCTL_COLD_SHIFT;
    out7[4] = (tctl & E1000_TCTL_SWXOFF) ? 1u : 0u;
    out7[5] = (tctl & E1000_TCTL_RTLC) ? 1u : 0u;
    out7[6] = (tctl & E1000_TCTL_NRTU) ? 1u : 0u;
    return E1000_OK;
}

/* ---- Descriptor ring queue RDH/RDT/TDH/TDT wraparound helpers ---- */

WASM_EXPORT DWORD e1000_ring_mask_len(DWORD raw_len) {
    return raw_len & E1000_RING_LEN_MASK;
}

WASM_EXPORT DWORD e1000_ring_desc_count(DWORD raw_len) {
    return (raw_len & E1000_RING_LEN_MASK) >> 4;
}

WASM_EXPORT INT32 e1000_ring_next(DWORD idx, DWORD count) {
    if (count == 0u || idx >= count) return E1000_ERR_INDEX;
    idx = (idx + 1u);
    if (idx == count) idx = 0u;
    return (INT32)idx;
}

WASM_EXPORT INT32 e1000_ring_advance(DWORD idx, DWORD delta, DWORD count) {
    if (count == 0u || idx >= count) return E1000_ERR_INDEX;
    return (INT32)((idx + (delta % count)) % count);
}

WASM_EXPORT INT32 e1000_ring_distance(DWORD head, DWORD tail, DWORD count) {
    if (count == 0u || head >= count || tail >= count) return E1000_ERR_INDEX;
    if (tail >= head) return (INT32)(tail - head);
    return (INT32)((count - head) + tail);
}

WASM_EXPORT INT32 e1000_ring_free_slots(DWORD head, DWORD tail, DWORD count) {
    INT32 used = e1000_ring_distance(head, tail, count);
    if (used < 0) return used;
    return (INT32)(count - 1u) - used;
}

WASM_EXPORT DWORD e1000_ring_is_empty(DWORD head, DWORD tail, DWORD count) {
    if (count == 0u || head >= count || tail >= count) return 0u;
    return (head == tail) ? 1u : 0u;
}

WASM_EXPORT DWORD e1000_ring_is_full(DWORD head, DWORD tail, DWORD count) {
    DWORD next;
    if (count == 0u || head >= count || tail >= count) return 0u;
    next = tail + 1u;
    if (next == count) next = 0u;
    return (next == head) ? 1u : 0u;
}

WASM_EXPORT DWORD e1000_rx_below_rdmts(DWORD avail_after, DWORD count, DWORD rctl) {
    DWORD rdmts;
    DWORD threshold;
    if (count == 0u) return 0u;
    rdmts = (rctl & E1000_RCTL_RDMTS_MASK) >> E1000_RCTL_RDMTS_SHIFT;
    if (rdmts >= 3u) return 0u;
    threshold = count >> (rdmts + 1u);
    return (avail_after <= threshold) ? 1u : 0u;
}

/*
 * Compute 64-bit physical address of descriptor `idx` in a ring at (base_lo, base_hi).
 * Writes [0] addr_lo, [1] addr_hi.
 */
WASM_EXPORT INT32 e1000_ring_desc_addr(
    DWORD base_lo,
    DWORD base_hi,
    DWORD idx,
    DWORD count,
    DWORD *out_addr2
) {
    DWORD aligned_lo;
    QWORD addr;
    if (!out_addr2) return E1000_ERR_NULL;
    if (count == 0u || idx >= count) return E1000_ERR_INDEX;
    aligned_lo = base_lo & ~0xFu;
    addr = (((QWORD)base_hi << 32) | (QWORD)aligned_lo) + ((QWORD)idx * E1000_DESC_SIZE);
    out_addr2[0] = (DWORD)(addr & 0xFFFFFFFFu);
    out_addr2[1] = (DWORD)(addr >> 32);
    return E1000_OK;
}

/* ---- Ones-complement checksum & EEPROM helpers ---- */

WASM_EXPORT DWORD e1000_checksum_fold(DWORD sum) {
    while (sum > 0xFFFFu) {
        sum = (sum & 0xFFFFu) + (sum >> 16);
    }
    return sum;
}

WASM_EXPORT WORD e1000_checksum_buf(const BYTE *buf, DWORD start, DWORD end) {
    DWORD sum = 0u;
    DWORD i = start;
    if (!buf || start >= end) return 0xFFFFu;
    while (i + 1u < end) {
        sum += ((DWORD)buf[i] << 8) | (DWORD)buf[i + 1u];
        i += 2u;
    }
    if (i < end) {
        sum += (DWORD)buf[i] << 8;
    }
    return (WORD)(~e1000_checksum_fold(sum) & 0xFFFFu);
}

WASM_EXPORT INT32 e1000_checksum_insert(BYTE *buf, DWORD len, DWORD start, DWORD at, DWORD end) {
    DWORD stop;
    WORD c;
    if (!buf) return E1000_ERR_NULL;
    stop = (end > 0u && end < len) ? end : len;
    if (at + 1u >= len || start >= stop) return E1000_ERR_PARAM;
    c = e1000_checksum_buf(buf, start, stop);
    buf[at] = (BYTE)((c >> 8) & 0xFFu);
    buf[at + 1u] = (BYTE)(c & 0xFFu);
    return E1000_OK;
}

WASM_EXPORT WORD e1000_eeprom_fix_checksum(WORD *words64) {
    DWORD sum = 0u;
    DWORD i;
    WORD fix;
    if (!words64) return 0u;
    for (i = 0u; i < E1000_EEPROM_WORDS - 1u; i++) {
        sum += (DWORD)words64[i];
    }
    fix = (WORD)((E1000_EEPROM_SUM_TARGET - sum) & 0xFFFFu);
    words64[E1000_EEPROM_WORDS - 1u] = fix;
    return fix;
}

WASM_EXPORT DWORD e1000_eeprom_checksum_ok(const WORD *words64) {
    DWORD sum = 0u;
    DWORD i;
    if (!words64) return 0u;
    for (i = 0u; i < E1000_EEPROM_WORDS; i++) {
        sum += (DWORD)words64[i];
    }
    return ((sum & 0xFFFFu) == E1000_EEPROM_SUM_TARGET) ? 1u : 0u;
}
