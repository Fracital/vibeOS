/*
 * Standalone freestanding wasm32 NVM Express 2.0 queue codec and controller
 * register helper module.
 *
 * Implements:
 *   - 64-byte Submission Queue Entry (SQE) encode, decode, validation, and
 *     builders for Admin and NVM commands (NVMe Base Spec 2.0 Section 4.2).
 *   - 16-byte Completion Queue Entry (CQE) encode, decode, phase bit, status
 *     code type/code unpacking, and status name lookup (Section 4.6).
 *   - Controller register encoders/decoders for CAP, VS, AQA, CC, CSTS, and
 *     doorbell offset calculation (Section 3.1.3).
 *   - Admin and NVM I/O command opcode name tables and lookup helpers.
 *   - NVMe SQ/CQ ring queue state machine with wraparound and dual producer/
 *     consumer phase bit flipping.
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

/* Module version: NVMe Base Specification 2.0.0 */
#define NVME_MODULE_VERSION             0x00020000u

/* ---- Error codes ---- */

#define NVME_OK                         0
#define NVME_ERR_NULL                   (-1)
#define NVME_ERR_PARAM                  (-2)
#define NVME_ERR_SIZE                   (-3)
#define NVME_ERR_FULL                   (-4)
#define NVME_ERR_EMPTY                  (-5)
#define NVME_ERR_PHASE                  (-6)
#define NVME_ERR_NO_QUEUE               (-7)
#define NVME_ERR_BAD_QID                (-8)
#define NVME_ERR_BAD_DEPTH              (-9)
#define NVME_ERR_BAD_FIELD              (-10)
#define NVME_ERR_NOT_FOUND              (-11)

/* ---- Core NVMe geometry constants ---- */

#define NVME_SQE_SIZE                   64u
#define NVME_CQE_SIZE                   16u
#define NVME_MIN_QUEUE_DEPTH            2u
#define NVME_MAX_QUEUE_DEPTH            65536u
#define NVME_ADMIN_MAX_DEPTH            4096u
#define NVME_MAX_QUEUE_PAIRS            16u
#define NVME_SCRATCH_SIZE               4096u

/* ---- Controller register offsets (Section 3.1.3) ---- */

#define NVME_REG_CAP                    0x0000u
#define NVME_REG_VS                     0x0008u
#define NVME_REG_INTMS                  0x000Cu
#define NVME_REG_INTMC                  0x0010u
#define NVME_REG_CC                     0x0014u
#define NVME_REG_CSTS                   0x001Cu
#define NVME_REG_NSSR                   0x0020u
#define NVME_REG_AQA                    0x0024u
#define NVME_REG_ASQ                    0x0028u
#define NVME_REG_ACQ                    0x0030u
#define NVME_REG_CMBLOC                 0x0038u
#define NVME_REG_CMBSZ                  0x003Cu
#define NVME_REG_DBS                    0x1000u

/* ---- Status Code Types (Section 4.6.1.2) ---- */

#define NVME_SCT_GENERIC                0u
#define NVME_SCT_CMD_SPECIFIC           1u
#define NVME_SCT_MEDIA_ERROR            2u
#define NVME_SCT_PATH_RELATED           3u
#define NVME_SCT_VENDOR_SPECIFIC        7u

/* ---- Common Generic Command Status Codes ---- */

#define NVME_SC_SUCCESS                 0x00u
#define NVME_SC_INVALID_OPCODE          0x01u
#define NVME_SC_INVALID_FIELD           0x02u
#define NVME_SC_CMD_ID_CONFLICT         0x03u
#define NVME_SC_DATA_XFER_ERROR         0x04u
#define NVME_SC_ABORTED_POWER_LOSS      0x05u
#define NVME_SC_INTERNAL_ERROR          0x06u
#define NVME_SC_ABORT_REQUESTED         0x07u
#define NVME_SC_ABORT_SQ_DELETION       0x08u
#define NVME_SC_ABORT_FAILED_FUSE       0x09u
#define NVME_SC_ABORT_MISSING_FUSE      0x0Au
#define NVME_SC_INVALID_NAMESPACE       0x0Bu
#define NVME_SC_CMD_SEQ_ERROR           0x0Cu
#define NVME_SC_INVALID_SGL_DESC        0x0Du
#define NVME_SC_INVALID_NUM_SGL         0x0Eu
#define NVME_SC_DATA_SGL_LEN_INVALID    0x0Fu
#define NVME_SC_META_SGL_LEN_INVALID    0x10u
#define NVME_SC_SGL_DESC_TYPE_INVALID   0x11u
#define NVME_SC_INVALID_USE_CMB         0x12u
#define NVME_SC_PRP_OFFSET_INVALID      0x13u
#define NVME_SC_LBA_OUT_OF_RANGE        0x80u
#define NVME_SC_CAP_EXCEEDED            0x81u
#define NVME_SC_NS_NOT_READY            0x82u

/* ---- Admin Command Opcodes (Section 5) ---- */

#define NVME_ADM_DELETE_SQ              0x00u
#define NVME_ADM_CREATE_SQ              0x01u
#define NVME_ADM_GET_LOG_PAGE           0x02u
#define NVME_ADM_DELETE_CQ              0x04u
#define NVME_ADM_CREATE_CQ              0x05u
#define NVME_ADM_IDENTIFY               0x06u
#define NVME_ADM_ABORT                  0x08u
#define NVME_ADM_SET_FEATURES           0x09u
#define NVME_ADM_GET_FEATURES           0x0Au
#define NVME_ADM_ASYNC_EVENT_REQ        0x0Cu
#define NVME_ADM_NS_MGMT                0x0Du
#define NVME_ADM_FW_COMMIT              0x10u
#define NVME_ADM_FW_DOWNLOAD            0x11u
#define NVME_ADM_DEVICE_SELF_TEST       0x14u
#define NVME_ADM_NS_ATTACH              0x15u
#define NVME_ADM_KEEP_ALIVE             0x18u
#define NVME_ADM_DIRECTIVE_SEND         0x19u
#define NVME_ADM_DIRECTIVE_RECV         0x1Au
#define NVME_ADM_VIRT_MGMT              0x1Cu
#define NVME_ADM_NVME_MI_SEND           0x1Du
#define NVME_ADM_NVME_MI_RECV           0x1Eu
#define NVME_ADM_CAPACITY_MGMT          0x20u
#define NVME_ADM_DB_BUF_CFG             0x7Cu
#define NVME_ADM_FABRICS                0x7Fu
#define NVME_ADM_FORMAT_NVM             0x80u
#define NVME_ADM_SECURITY_SEND          0x81u
#define NVME_ADM_SECURITY_RECV          0x82u
#define NVME_ADM_SANITIZE               0x84u
#define NVME_ADM_GET_LBA_STATUS         0x86u

/* ---- NVM Command Set I/O Opcodes ---- */

#define NVME_CMD_FLUSH                  0x00u
#define NVME_CMD_WRITE                  0x01u
#define NVME_CMD_READ                   0x02u
#define NVME_CMD_WRITE_UNCOR            0x04u
#define NVME_CMD_COMPARE                0x05u
#define NVME_CMD_WRITE_ZEROES           0x08u
#define NVME_CMD_DSM                    0x09u
#define NVME_CMD_VERIFY                 0x0Cu
#define NVME_CMD_RESV_REGISTER          0x0Du
#define NVME_CMD_RESV_REPORT            0x0Eu
#define NVME_CMD_RESV_ACQUIRE           0x11u
#define NVME_CMD_RESV_RELEASE           0x15u
#define NVME_CMD_COPY                   0x19u

/* ---- SQE field constants ---- */

#define NVME_FUSE_NORMAL                0u
#define NVME_FUSE_FIRST                 1u
#define NVME_FUSE_SECOND                2u

#define NVME_PSDT_PRP                   0u
#define NVME_PSDT_SGL_MPTR_CONTIG       1u
#define NVME_PSDT_SGL_MPTR_SGL          2u

/* ---- Internal freestanding helpers (prevent libc imports) ---- */

INTERNAL void nvme_zero(void *dst, size_t n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    while (n > 0u) {
        *p++ = 0u;
        n--;
    }
}

INTERNAL void nvme_copy(void *dst, const void *src, size_t n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    while (n > 0u) {
        *d++ = *s++;
        n--;
    }
}

INTERNAL DWORD nvme_strlen(const char *s) {
    DWORD n = 0u;
    if (!s) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

INTERNAL INT32 nvme_copy_cstr(const char *src, BYTE *out, DWORD cap) {
    DWORD len;
    DWORD i;
    if (!src || !out || cap == 0u) {
        return NVME_ERR_PARAM;
    }
    len = nvme_strlen(src);
    if (len >= cap) {
        len = cap - 1u;
    }
    for (i = 0u; i < len; i++) {
        out[i] = (BYTE)src[i];
    }
    out[len] = 0u;
    return (INT32)len;
}

/* ---- Little-endian load/store helpers ---- */

INTERNAL WORD nvme_rd16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD nvme_rd32(const BYTE *p) {
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

INTERNAL QWORD nvme_rd64(const BYTE *p) {
    return ((QWORD)nvme_rd32(p)) |
           ((QWORD)nvme_rd32(p + 4u) << 32);
}

INTERNAL void nvme_wr16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void nvme_wr32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void nvme_wr64(BYTE *p, QWORD v) {
    nvme_wr32(p, (DWORD)(v & 0xFFFFFFFFu));
    nvme_wr32(p + 4u, (DWORD)(v >> 32));
}

/* ---- Public structures ---- */

typedef struct NvmeSqe {
    BYTE  opc;
    BYTE  fuse;
    BYTE  psdt;
    BYTE  reserved0;
    WORD  cid;
    WORD  reserved1;
    DWORD nsid;
    DWORD cdw2;
    DWORD cdw3;
    QWORD mptr;
    QWORD prp1;
    QWORD prp2;
    DWORD cdw10;
    DWORD cdw11;
    DWORD cdw12;
    DWORD cdw13;
    DWORD cdw14;
    DWORD cdw15;
} NvmeSqe;

typedef struct NvmeCqe {
    DWORD dw0;
    DWORD dw1;
    WORD  sq_head;
    WORD  sq_id;
    WORD  cid;
    WORD  status_raw;
    BYTE  phase;
    BYTE  sc;
    BYTE  sct;
    BYTE  crd;
    BYTE  more;
    BYTE  dnr;
    WORD  reserved;
} NvmeCqe;

typedef struct NvmeCapInfo {
    WORD  mqes;
    BYTE  cqr;
    BYTE  ams;
    BYTE  to;
    BYTE  dstrd;
    BYTE  nssrs;
    BYTE  bps;
    BYTE  css;
    BYTE  cps;
    BYTE  mpsmin;
    BYTE  mpsmax;
    BYTE  pmrs;
    BYTE  cmbs;
    BYTE  nsss;
    BYTE  crms;
} NvmeCapInfo;

typedef struct NvmeCcInfo {
    BYTE en;
    BYTE css;
    BYTE mps;
    BYTE ams;
    BYTE shn;
    BYTE iosqes;
    BYTE iocqes;
    BYTE crime;
} NvmeCcInfo;

typedef struct NvmeCstsInfo {
    BYTE rdy;
    BYTE cfs;
    BYTE shst;
    BYTE nssro;
    BYTE pp;
    BYTE st;
    WORD reserved;
} NvmeCstsInfo;

typedef struct NvmeQueuePair {
    BYTE  in_use;
    BYTE  is_admin;
    BYTE  cq_prod_phase;
    BYTE  cq_cons_phase;
    WORD  qid;
    WORD  cq_iv;
    BYTE  irq_enabled;
    BYTE  reserved0;
    WORD  reserved1;
    DWORD sq_depth;
    DWORD sq_head;
    DWORD sq_tail;
    DWORD sq_db_tail;
    DWORD cq_depth;
    DWORD cq_head;
    DWORD cq_tail;
    DWORD cq_db_head;
    QWORD sq_base_addr;
    QWORD cq_base_addr;
    QWORD sq_submitted;
    QWORD sq_consumed;
    QWORD sq_wraps;
    QWORD cq_posted;
    QWORD cq_reaped;
    QWORD cq_wraps;
} NvmeQueuePair;

/* ---- Static module storage ---- */

static BYTE g_nvme_scratch[NVME_SCRATCH_SIZE];
static NvmeQueuePair g_nvme_qpairs[NVME_MAX_QUEUE_PAIRS];

/* ---- Opcode tables ---- */

typedef struct NvmeOpcodeEntry {
    BYTE opc;
    const char *name;
} NvmeOpcodeEntry;

static const NvmeOpcodeEntry g_admin_opcodes[] = {
    { NVME_ADM_DELETE_SQ,        "Delete I/O Submission Queue" },
    { NVME_ADM_CREATE_SQ,        "Create I/O Submission Queue" },
    { NVME_ADM_GET_LOG_PAGE,     "Get Log Page" },
    { NVME_ADM_DELETE_CQ,        "Delete I/O Completion Queue" },
    { NVME_ADM_CREATE_CQ,        "Create I/O Completion Queue" },
    { NVME_ADM_IDENTIFY,         "Identify" },
    { NVME_ADM_ABORT,            "Abort" },
    { NVME_ADM_SET_FEATURES,     "Set Features" },
    { NVME_ADM_GET_FEATURES,     "Get Features" },
    { NVME_ADM_ASYNC_EVENT_REQ,  "Asynchronous Event Request" },
    { NVME_ADM_NS_MGMT,          "Namespace Management" },
    { NVME_ADM_FW_COMMIT,        "Firmware Commit" },
    { NVME_ADM_FW_DOWNLOAD,      "Firmware Image Download" },
    { NVME_ADM_DEVICE_SELF_TEST, "Device Self-test" },
    { NVME_ADM_NS_ATTACH,        "Namespace Attachment" },
    { NVME_ADM_KEEP_ALIVE,       "Keep Alive" },
    { NVME_ADM_DIRECTIVE_SEND,   "Directive Send" },
    { NVME_ADM_DIRECTIVE_RECV,   "Directive Receive" },
    { NVME_ADM_VIRT_MGMT,        "Virtualization Management" },
    { NVME_ADM_NVME_MI_SEND,     "NVMe-MI Send" },
    { NVME_ADM_NVME_MI_RECV,     "NVMe-MI Receive" },
    { NVME_ADM_CAPACITY_MGMT,    "Capacity Management" },
    { NVME_ADM_DB_BUF_CFG,       "Doorbell Buffer Config" },
    { NVME_ADM_FABRICS,          "Fabrics Commands" },
    { NVME_ADM_FORMAT_NVM,       "Format NVM" },
    { NVME_ADM_SECURITY_SEND,    "Security Send" },
    { NVME_ADM_SECURITY_RECV,    "Security Receive" },
    { NVME_ADM_SANITIZE,         "Sanitize" },
    { NVME_ADM_GET_LBA_STATUS,   "Get LBA Status" }
};

static const NvmeOpcodeEntry g_nvm_opcodes[] = {
    { NVME_CMD_FLUSH,            "Flush" },
    { NVME_CMD_WRITE,            "Write" },
    { NVME_CMD_READ,             "Read" },
    { NVME_CMD_WRITE_UNCOR,      "Write Uncorrectable" },
    { NVME_CMD_COMPARE,          "Compare" },
    { NVME_CMD_WRITE_ZEROES,     "Write Zeroes" },
    { NVME_CMD_DSM,              "Dataset Management" },
    { NVME_CMD_VERIFY,           "Verify" },
    { NVME_CMD_RESV_REGISTER,    "Reservation Register" },
    { NVME_CMD_RESV_REPORT,      "Reservation Report" },
    { NVME_CMD_RESV_ACQUIRE,     "Reservation Acquire" },
    { NVME_CMD_RESV_RELEASE,     "Reservation Release" },
    { NVME_CMD_COPY,             "Copy" }
};

#define NVME_ADMIN_OPCODE_COUNT ((DWORD)(sizeof(g_admin_opcodes) / sizeof(g_admin_opcodes[0])))
#define NVME_NVM_OPCODE_COUNT   ((DWORD)(sizeof(g_nvm_opcodes) / sizeof(g_nvm_opcodes[0])))

INTERNAL const char *nvme_lookup_opcode(const NvmeOpcodeEntry *tbl, DWORD count, BYTE opc) {
    DWORD i;
    for (i = 0u; i < count; i++) {
        if (tbl[i].opc == opc) {
            return tbl[i].name;
        }
    }
    return "Unknown";
}

INTERNAL BYTE nvme_has_opcode(const NvmeOpcodeEntry *tbl, DWORD count, BYTE opc) {
    DWORD i;
    for (i = 0u; i < count; i++) {
        if (tbl[i].opc == opc) {
            return 1u;
        }
    }
    return 0u;
}

/* ---- Module info & scratch helpers ---- */

WASM_EXPORT DWORD nvme_module_version(void) {
    return NVME_MODULE_VERSION;
}

WASM_EXPORT BYTE *nvme_scratch_ptr(void) {
    return g_nvme_scratch;
}

WASM_EXPORT DWORD nvme_scratch_size(void) {
    return NVME_SCRATCH_SIZE;
}

WASM_EXPORT DWORD nvme_sqe_size(void) {
    return NVME_SQE_SIZE;
}

WASM_EXPORT DWORD nvme_cqe_size(void) {
    return NVME_CQE_SIZE;
}

/* ---- Opcode table exports ---- */

WASM_EXPORT DWORD nvme_admin_opcode_count(void) {
    return NVME_ADMIN_OPCODE_COUNT;
}

WASM_EXPORT DWORD nvme_nvm_opcode_count(void) {
    return NVME_NVM_OPCODE_COUNT;
}

WASM_EXPORT const char *nvme_admin_opcode_name(BYTE opc) {
    return nvme_lookup_opcode(g_admin_opcodes, NVME_ADMIN_OPCODE_COUNT, opc);
}

WASM_EXPORT const char *nvme_nvm_opcode_name(BYTE opc) {
    return nvme_lookup_opcode(g_nvm_opcodes, NVME_NVM_OPCODE_COUNT, opc);
}

WASM_EXPORT const char *nvme_opcode_name(BYTE is_admin, BYTE opc) {
    if (is_admin != 0u) {
        return nvme_admin_opcode_name(opc);
    }
    return nvme_nvm_opcode_name(opc);
}

WASM_EXPORT BYTE nvme_admin_opcode_known(BYTE opc) {
    return nvme_has_opcode(g_admin_opcodes, NVME_ADMIN_OPCODE_COUNT, opc);
}

WASM_EXPORT BYTE nvme_nvm_opcode_known(BYTE opc) {
    return nvme_has_opcode(g_nvm_opcodes, NVME_NVM_OPCODE_COUNT, opc);
}

WASM_EXPORT INT32 nvme_admin_opcode_copy_name(BYTE opc, BYTE *out, DWORD cap) {
    return nvme_copy_cstr(nvme_admin_opcode_name(opc), out, cap);
}

WASM_EXPORT INT32 nvme_nvm_opcode_copy_name(BYTE opc, BYTE *out, DWORD cap) {
    return nvme_copy_cstr(nvme_nvm_opcode_name(opc), out, cap);
}

/* ---- 64-byte SQE encode / decode / validate ---- */

WASM_EXPORT INT32 nvme_sqe_encode(
    BYTE *out64,
    BYTE opc,
    BYTE fuse,
    BYTE psdt,
    WORD cid,
    DWORD nsid,
    QWORD mptr,
    QWORD prp1,
    QWORD prp2,
    DWORD cdw10,
    DWORD cdw11,
    DWORD cdw12,
    DWORD cdw13,
    DWORD cdw14,
    DWORD cdw15
) {
    BYTE flags;
    if (!out64) {
        return NVME_ERR_NULL;
    }
    if (fuse > 3u || psdt > 3u) {
        return NVME_ERR_BAD_FIELD;
    }
    nvme_zero(out64, NVME_SQE_SIZE);
    flags = (BYTE)((fuse & 0x03u) | ((psdt & 0x03u) << 6));
    out64[0] = opc;
    out64[1] = flags;
    nvme_wr16(out64 + 2u, cid);
    nvme_wr32(out64 + 4u, nsid);
    nvme_wr64(out64 + 16u, mptr);
    nvme_wr64(out64 + 24u, prp1);
    nvme_wr64(out64 + 32u, prp2);
    nvme_wr32(out64 + 40u, cdw10);
    nvme_wr32(out64 + 44u, cdw11);
    nvme_wr32(out64 + 48u, cdw12);
    nvme_wr32(out64 + 52u, cdw13);
    nvme_wr32(out64 + 56u, cdw14);
    nvme_wr32(out64 + 60u, cdw15);
    return NVME_OK;
}

WASM_EXPORT INT32 nvme_sqe_encode_struct(BYTE *out64, const NvmeSqe *sqe) {
    INT32 rc;
    if (!out64 || !sqe) {
        return NVME_ERR_NULL;
    }
    rc = nvme_sqe_encode(
        out64,
        sqe->opc,
        sqe->fuse,
        sqe->psdt,
        sqe->cid,
        sqe->nsid,
        sqe->mptr,
        sqe->prp1,
        sqe->prp2,
        sqe->cdw10,
        sqe->cdw11,
        sqe->cdw12,
        sqe->cdw13,
        sqe->cdw14,
        sqe->cdw15
    );
    if (rc != NVME_OK) {
        return rc;
    }
    nvme_wr32(out64 + 8u, sqe->cdw2);
    nvme_wr32(out64 + 12u, sqe->cdw3);
    return NVME_OK;
}

WASM_EXPORT INT32 nvme_sqe_decode_struct(const BYTE *in64, NvmeSqe *out) {
    if (!in64 || !out) {
        return NVME_ERR_NULL;
    }
    nvme_zero(out, sizeof(NvmeSqe));
    out->opc   = in64[0];
    out->fuse  = (BYTE)(in64[1] & 0x03u);
    out->psdt  = (BYTE)((in64[1] >> 6) & 0x03u);
    out->cid   = nvme_rd16(in64 + 2u);
    out->nsid  = nvme_rd32(in64 + 4u);
    out->cdw2  = nvme_rd32(in64 + 8u);
    out->cdw3  = nvme_rd32(in64 + 12u);
    out->mptr  = nvme_rd64(in64 + 16u);
    out->prp1  = nvme_rd64(in64 + 24u);
    out->prp2  = nvme_rd64(in64 + 32u);
    out->cdw10 = nvme_rd32(in64 + 40u);
    out->cdw11 = nvme_rd32(in64 + 44u);
    out->cdw12 = nvme_rd32(in64 + 48u);
    out->cdw13 = nvme_rd32(in64 + 52u);
    out->cdw14 = nvme_rd32(in64 + 56u);
    out->cdw15 = nvme_rd32(in64 + 60u);
    return NVME_OK;
}

WASM_EXPORT BYTE nvme_sqe_get_opc(const BYTE *in64) {
    return in64 ? in64[0] : 0u;
}

WASM_EXPORT BYTE nvme_sqe_get_fuse(const BYTE *in64) {
    return in64 ? (BYTE)(in64[1] & 0x03u) : 0u;
}

WASM_EXPORT BYTE nvme_sqe_get_psdt(const BYTE *in64) {
    return in64 ? (BYTE)((in64[1] >> 6) & 0x03u) : 0u;
}

WASM_EXPORT WORD nvme_sqe_get_cid(const BYTE *in64) {
    return in64 ? nvme_rd16(in64 + 2u) : 0u;
}

WASM_EXPORT DWORD nvme_sqe_get_nsid(const BYTE *in64) {
    return in64 ? nvme_rd32(in64 + 4u) : 0u;
}

WASM_EXPORT QWORD nvme_sqe_get_mptr(const BYTE *in64) {
    return in64 ? nvme_rd64(in64 + 16u) : 0u;
}

WASM_EXPORT QWORD nvme_sqe_get_prp1(const BYTE *in64) {
    return in64 ? nvme_rd64(in64 + 24u) : 0u;
}

WASM_EXPORT QWORD nvme_sqe_get_prp2(const BYTE *in64) {
    return in64 ? nvme_rd64(in64 + 32u) : 0u;
}

WASM_EXPORT DWORD nvme_sqe_get_cdw(const BYTE *in64, BYTE index) {
    if (!in64 || index > 15u) {
        return 0u;
    }
    return nvme_rd32(in64 + ((DWORD)index * 4u));
}

WASM_EXPORT INT32 nvme_sqe_set_cdw(BYTE *out64, BYTE index, DWORD val) {
    if (!out64) {
        return NVME_ERR_NULL;
    }
    if (index > 15u) {
        return NVME_ERR_PARAM;
    }
    nvme_wr32(out64 + ((DWORD)index * 4u), val);
    return NVME_OK;
}

WASM_EXPORT INT32 nvme_sqe_validate(const BYTE *in64) {
    BYTE fuse;
    BYTE psdt;
    BYTE rsv_bits;
    if (!in64) {
        return NVME_ERR_NULL;
    }
    fuse = (BYTE)(in64[1] & 0x03u);
    rsv_bits = (BYTE)((in64[1] >> 2) & 0x0Fu);
    psdt = (BYTE)((in64[1] >> 6) & 0x03u);
    if (fuse == 3u || psdt == 3u || rsv_bits != 0u) {
        return NVME_ERR_BAD_FIELD;
    }
    return NVME_OK;
}

/* ---- Convenience SQE command builders ---- */

WASM_EXPORT INT32 nvme_sqe_build_identify(
    BYTE *out64,
    WORD cid,
    DWORD nsid,
    QWORD prp1,
    QWORD prp2,
    BYTE cns,
    WORD cntid
) {
    DWORD cdw10 = ((DWORD)cns) | ((DWORD)cntid << 16);
    return nvme_sqe_encode(
        out64, NVME_ADM_IDENTIFY, NVME_FUSE_NORMAL, NVME_PSDT_PRP,
        cid, nsid, 0u, prp1, prp2, cdw10, 0u, 0u, 0u, 0u, 0u
    );
}

WASM_EXPORT INT32 nvme_sqe_build_create_io_cq(
    BYTE *out64,
    WORD cid,
    QWORD prp1,
    WORD qid,
    WORD qsize_zero_based,
    BYTE physically_contig,
    BYTE irq_enabled,
    WORD irq_vector
) {
    DWORD cdw10 = ((DWORD)qid) | ((DWORD)qsize_zero_based << 16);
    DWORD cdw11 = ((DWORD)(physically_contig ? 1u : 0u)) |
                  ((DWORD)(irq_enabled ? 1u : 0u) << 1) |
                  ((DWORD)irq_vector << 16);
    return nvme_sqe_encode(
        out64, NVME_ADM_CREATE_CQ, NVME_FUSE_NORMAL, NVME_PSDT_PRP,
        cid, 0u, 0u, prp1, 0u, cdw10, cdw11, 0u, 0u, 0u, 0u
    );
}

WASM_EXPORT INT32 nvme_sqe_build_create_io_sq(
    BYTE *out64,
    WORD cid,
    QWORD prp1,
    WORD qid,
    WORD qsize_zero_based,
    BYTE physically_contig,
    BYTE qprio,
    WORD cqid
) {
    DWORD cdw10 = ((DWORD)qid) | ((DWORD)qsize_zero_based << 16);
    DWORD cdw11 = ((DWORD)(physically_contig ? 1u : 0u)) |
                  ((DWORD)(qprio & 0x03u) << 1) |
                  ((DWORD)cqid << 16);
    return nvme_sqe_encode(
        out64, NVME_ADM_CREATE_SQ, NVME_FUSE_NORMAL, NVME_PSDT_PRP,
        cid, 0u, 0u, prp1, 0u, cdw10, cdw11, 0u, 0u, 0u, 0u
    );
}

WASM_EXPORT INT32 nvme_sqe_build_delete_io_queue(
    BYTE *out64,
    BYTE is_sq,
    WORD cid,
    WORD qid
) {
    BYTE opc = is_sq ? NVME_ADM_DELETE_SQ : NVME_ADM_DELETE_CQ;
    return nvme_sqe_encode(
        out64, opc, NVME_FUSE_NORMAL, NVME_PSDT_PRP,
        cid, 0u, 0u, 0u, 0u, (DWORD)qid, 0u, 0u, 0u, 0u, 0u
    );
}

WASM_EXPORT INT32 nvme_sqe_build_get_features(
    BYTE *out64,
    WORD cid,
    DWORD nsid,
    QWORD prp1,
    BYTE fid,
    BYTE sel,
    DWORD cdw11
) {
    DWORD cdw10 = ((DWORD)fid) | ((DWORD)(sel & 0x07u) << 8);
    return nvme_sqe_encode(
        out64, NVME_ADM_GET_FEATURES, NVME_FUSE_NORMAL, NVME_PSDT_PRP,
        cid, nsid, 0u, prp1, 0u, cdw10, cdw11, 0u, 0u, 0u, 0u
    );
}

WASM_EXPORT INT32 nvme_sqe_build_set_features(
    BYTE *out64,
    WORD cid,
    DWORD nsid,
    QWORD prp1,
    BYTE fid,
    BYTE save,
    DWORD cdw11
) {
    DWORD cdw10 = ((DWORD)fid) | ((DWORD)(save ? 1u : 0u) << 31);
    return nvme_sqe_encode(
        out64, NVME_ADM_SET_FEATURES, NVME_FUSE_NORMAL, NVME_PSDT_PRP,
        cid, nsid, 0u, prp1, 0u, cdw10, cdw11, 0u, 0u, 0u, 0u
    );
}

WASM_EXPORT INT32 nvme_sqe_build_rw(
    BYTE *out64,
    BYTE is_write,
    WORD cid,
    DWORD nsid,
    QWORD prp1,
    QWORD prp2,
    QWORD slba,
    WORD nlb_zero_based,
    WORD ctrl_flags
) {
    BYTE opc = is_write ? NVME_CMD_WRITE : NVME_CMD_READ;
    DWORD cdw10 = (DWORD)(slba & 0xFFFFFFFFu);
    DWORD cdw11 = (DWORD)(slba >> 32);
    DWORD cdw12 = ((DWORD)nlb_zero_based) | ((DWORD)ctrl_flags << 16);
    return nvme_sqe_encode(
        out64, opc, NVME_FUSE_NORMAL, NVME_PSDT_PRP,
        cid, nsid, 0u, prp1, prp2, cdw10, cdw11, cdw12, 0u, 0u, 0u
    );
}

WASM_EXPORT INT32 nvme_sqe_build_flush(BYTE *out64, WORD cid, DWORD nsid) {
    return nvme_sqe_encode(
        out64, NVME_CMD_FLUSH, NVME_FUSE_NORMAL, NVME_PSDT_PRP,
        cid, nsid, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u, 0u
    );
}

WASM_EXPORT INT32 nvme_sqe_build_dsm(
    BYTE *out64,
    WORD cid,
    DWORD nsid,
    QWORD prp1,
    QWORD prp2,
    BYTE nr_zero_based,
    BYTE deallocate
) {
    DWORD cdw11 = deallocate ? (1u << 2) : 0u; /* AD bit */
    return nvme_sqe_encode(
        out64, NVME_CMD_DSM, NVME_FUSE_NORMAL, NVME_PSDT_PRP,
        cid, nsid, 0u, prp1, prp2, (DWORD)nr_zero_based, cdw11, 0u, 0u, 0u, 0u
    );
}

/* ---- 16-byte CQE encode / decode / status helpers ---- */

WASM_EXPORT WORD nvme_cqe_pack_status(
    BYTE phase,
    BYTE sct,
    BYTE sc,
    BYTE crd,
    BYTE more,
    BYTE dnr
) {
    WORD s = 0u;
    s |= (WORD)(phase & 0x01u);
    s |= (WORD)((WORD)sc << 1);
    s |= (WORD)((WORD)(sct & 0x07u) << 9);
    s |= (WORD)((WORD)(crd & 0x03u) << 12);
    s |= (WORD)((WORD)(more & 0x01u) << 14);
    s |= (WORD)((WORD)(dnr & 0x01u) << 15);
    return s;
}

WASM_EXPORT INT32 nvme_cqe_encode(
    BYTE *out16,
    DWORD dw0,
    DWORD dw1,
    WORD sq_head,
    WORD sq_id,
    WORD cid,
    BYTE phase,
    BYTE sct,
    BYTE sc,
    BYTE crd,
    BYTE more,
    BYTE dnr
) {
    WORD status;
    if (!out16) {
        return NVME_ERR_NULL;
    }
    status = nvme_cqe_pack_status(phase, sct, sc, crd, more, dnr);
    nvme_wr32(out16 + 0u, dw0);
    nvme_wr32(out16 + 4u, dw1);
    nvme_wr16(out16 + 8u, sq_head);
    nvme_wr16(out16 + 10u, sq_id);
    nvme_wr16(out16 + 12u, cid);
    nvme_wr16(out16 + 14u, status);
    return NVME_OK;
}

WASM_EXPORT INT32 nvme_cqe_encode_simple(
    BYTE *out16,
    DWORD dw0,
    DWORD dw1,
    WORD sq_head,
    WORD sq_id,
    WORD cid,
    BYTE phase,
    BYTE sct,
    BYTE sc
) {
    return nvme_cqe_encode(out16, dw0, dw1, sq_head, sq_id, cid, phase, sct, sc, 0u, 0u, 0u);
}

WASM_EXPORT INT32 nvme_cqe_decode_struct(const BYTE *in16, NvmeCqe *out) {
    WORD st;
    if (!in16 || !out) {
        return NVME_ERR_NULL;
    }
    st = nvme_rd16(in16 + 14u);
    out->dw0        = nvme_rd32(in16 + 0u);
    out->dw1        = nvme_rd32(in16 + 4u);
    out->sq_head    = nvme_rd16(in16 + 8u);
    out->sq_id      = nvme_rd16(in16 + 10u);
    out->cid        = nvme_rd16(in16 + 12u);
    out->status_raw = st;
    out->phase      = (BYTE)(st & 0x01u);
    out->sc         = (BYTE)((st >> 1) & 0xFFu);
    out->sct        = (BYTE)((st >> 9) & 0x07u);
    out->crd        = (BYTE)((st >> 12) & 0x03u);
    out->more       = (BYTE)((st >> 14) & 0x01u);
    out->dnr        = (BYTE)((st >> 15) & 0x01u);
    out->reserved   = 0u;
    return NVME_OK;
}

WASM_EXPORT DWORD nvme_cqe_get_dw0(const BYTE *in16) {
    return in16 ? nvme_rd32(in16 + 0u) : 0u;
}

WASM_EXPORT DWORD nvme_cqe_get_dw1(const BYTE *in16) {
    return in16 ? nvme_rd32(in16 + 4u) : 0u;
}

WASM_EXPORT WORD nvme_cqe_get_sq_head(const BYTE *in16) {
    return in16 ? nvme_rd16(in16 + 8u) : 0u;
}

WASM_EXPORT WORD nvme_cqe_get_sq_id(const BYTE *in16) {
    return in16 ? nvme_rd16(in16 + 10u) : 0u;
}

WASM_EXPORT WORD nvme_cqe_get_cid(const BYTE *in16) {
    return in16 ? nvme_rd16(in16 + 12u) : 0u;
}

WASM_EXPORT WORD nvme_cqe_get_status_raw(const BYTE *in16) {
    return in16 ? nvme_rd16(in16 + 14u) : 0u;
}

WASM_EXPORT BYTE nvme_cqe_get_phase(const BYTE *in16) {
    return in16 ? (BYTE)(nvme_rd16(in16 + 14u) & 0x01u) : 0u;
}

WASM_EXPORT BYTE nvme_cqe_get_sc(const BYTE *in16) {
    return in16 ? (BYTE)((nvme_rd16(in16 + 14u) >> 1) & 0xFFu) : 0u;
}

WASM_EXPORT BYTE nvme_cqe_get_sct(const BYTE *in16) {
    return in16 ? (BYTE)((nvme_rd16(in16 + 14u) >> 9) & 0x07u) : 0u;
}

WASM_EXPORT BYTE nvme_cqe_get_crd(const BYTE *in16) {
    return in16 ? (BYTE)((nvme_rd16(in16 + 14u) >> 12) & 0x03u) : 0u;
}

WASM_EXPORT BYTE nvme_cqe_get_more(const BYTE *in16) {
    return in16 ? (BYTE)((nvme_rd16(in16 + 14u) >> 14) & 0x01u) : 0u;
}

WASM_EXPORT BYTE nvme_cqe_get_dnr(const BYTE *in16) {
    return in16 ? (BYTE)((nvme_rd16(in16 + 14u) >> 15) & 0x01u) : 0u;
}

WASM_EXPORT BYTE nvme_cqe_is_error(const BYTE *in16) {
    WORD st;
    if (!in16) {
        return 1u;
    }
    st = nvme_rd16(in16 + 14u);
    /* Mask out phase bit (0), CRD (13:12), M (14), DNR (15); test SCT+SC (11:1) */
    return ((st & 0x0FFEu) != 0u) ? 1u : 0u;
}

WASM_EXPORT const char *nvme_cqe_sct_name(BYTE sct) {
    switch (sct & 0x07u) {
    case NVME_SCT_GENERIC:         return "Generic Command Status";
    case NVME_SCT_CMD_SPECIFIC:    return "Command Specific Status";
    case NVME_SCT_MEDIA_ERROR:     return "Media and Data Integrity Errors";
    case NVME_SCT_PATH_RELATED:    return "Path Related Status";
    case NVME_SCT_VENDOR_SPECIFIC: return "Vendor Specific";
    default:                       return "Reserved";
    }
}

WASM_EXPORT const char *nvme_cqe_status_name(BYTE sct, BYTE sc) {
    if ((sct & 0x07u) != NVME_SCT_GENERIC) {
        return nvme_cqe_sct_name(sct);
    }
    switch (sc) {
    case NVME_SC_SUCCESS:               return "Successful Completion";
    case NVME_SC_INVALID_OPCODE:        return "Invalid Command Opcode";
    case NVME_SC_INVALID_FIELD:         return "Invalid Field in Command";
    case NVME_SC_CMD_ID_CONFLICT:       return "Command ID Conflict";
    case NVME_SC_DATA_XFER_ERROR:       return "Data Transfer Error";
    case NVME_SC_ABORTED_POWER_LOSS:    return "Commands Aborted due to Power Loss Notification";
    case NVME_SC_INTERNAL_ERROR:        return "Internal Error";
    case NVME_SC_ABORT_REQUESTED:       return "Command Abort Requested";
    case NVME_SC_ABORT_SQ_DELETION:     return "Command Aborted due to SQ Deletion";
    case NVME_SC_ABORT_FAILED_FUSE:     return "Command Aborted due to Failed Fused Command";
    case NVME_SC_ABORT_MISSING_FUSE:    return "Command Aborted due to Missing Fused Command";
    case NVME_SC_INVALID_NAMESPACE:     return "Invalid Namespace or Format";
    case NVME_SC_CMD_SEQ_ERROR:         return "Command Sequence Error";
    case NVME_SC_INVALID_SGL_DESC:      return "Invalid SGL Segment Descriptor";
    case NVME_SC_INVALID_NUM_SGL:       return "Invalid Number of SGL Descriptors";
    case NVME_SC_DATA_SGL_LEN_INVALID:  return "Data SGL Length Invalid";
    case NVME_SC_META_SGL_LEN_INVALID:  return "Metadata SGL Length Invalid";
    case NVME_SC_SGL_DESC_TYPE_INVALID: return "SGL Descriptor Type Invalid";
    case NVME_SC_INVALID_USE_CMB:       return "Invalid Use of Controller Memory Buffer";
    case NVME_SC_PRP_OFFSET_INVALID:    return "PRP Offset Invalid";
    case NVME_SC_LBA_OUT_OF_RANGE:      return "LBA Out of Range";
    case NVME_SC_CAP_EXCEEDED:          return "Capacity Exceeded";
    case NVME_SC_NS_NOT_READY:          return "Namespace Not Ready";
    default:                            return "Unknown Generic Status";
    }
}

/* ---- Controller Register Encoders / Decoders ---- */

/* CAP (64-bit, offset 0x00) */
WASM_EXPORT INT32 nvme_cap_decode(QWORD cap, NvmeCapInfo *out) {
    if (!out) {
        return NVME_ERR_NULL;
    }
    nvme_zero(out, sizeof(NvmeCapInfo));
    out->mqes   = (WORD)(cap & 0xFFFFu);
    out->cqr    = (BYTE)((cap >> 16) & 0x01u);
    out->ams    = (BYTE)((cap >> 17) & 0x03u);
    out->to     = (BYTE)((cap >> 24) & 0xFFu);
    out->dstrd  = (BYTE)((cap >> 32) & 0x0Fu);
    out->nssrs  = (BYTE)((cap >> 36) & 0x01u);
    out->css    = (BYTE)((cap >> 37) & 0xFFu);
    out->bps    = (BYTE)((cap >> 45) & 0x01u);
    out->cps    = (BYTE)((cap >> 46) & 0x03u);
    out->mpsmin = (BYTE)((cap >> 48) & 0x0Fu);
    out->mpsmax = (BYTE)((cap >> 52) & 0x0Fu);
    out->pmrs   = (BYTE)((cap >> 56) & 0x01u);
    out->cmbs   = (BYTE)((cap >> 57) & 0x01u);
    out->nsss   = (BYTE)((cap >> 58) & 0x01u);
    out->crms   = (BYTE)((cap >> 59) & 0x03u);
    return NVME_OK;
}

WASM_EXPORT QWORD nvme_cap_encode(
    WORD mqes,
    BYTE cqr,
    BYTE ams,
    BYTE to,
    BYTE dstrd,
    BYTE nssrs,
    BYTE css,
    BYTE mpsmin,
    BYTE mpsmax
) {
    QWORD cap = 0u;
    cap |= (QWORD)mqes;
    cap |= ((QWORD)(cqr & 0x01u) << 16);
    cap |= ((QWORD)(ams & 0x03u) << 17);
    cap |= ((QWORD)to << 24);
    cap |= ((QWORD)(dstrd & 0x0Fu) << 32);
    cap |= ((QWORD)(nssrs & 0x01u) << 36);
    cap |= ((QWORD)css << 37);
    cap |= ((QWORD)(mpsmin & 0x0Fu) << 48);
    cap |= ((QWORD)(mpsmax & 0x0Fu) << 52);
    return cap;
}

WASM_EXPORT DWORD nvme_cap_mqes_entries(QWORD cap) {
    return (DWORD)(cap & 0xFFFFu) + 1u;
}

WASM_EXPORT DWORD nvme_cap_doorbell_stride_bytes(QWORD cap) {
    BYTE dstrd = (BYTE)((cap >> 32) & 0x0Fu);
    return 1u << (2u + (DWORD)dstrd);
}

WASM_EXPORT DWORD nvme_cap_mpsmin_bytes(QWORD cap) {
    BYTE mpsmin = (BYTE)((cap >> 48) & 0x0Fu);
    return 1u << (12u + (DWORD)mpsmin);
}

WASM_EXPORT DWORD nvme_cap_mpsmax_bytes(QWORD cap) {
    BYTE mpsmax = (BYTE)((cap >> 52) & 0x0Fu);
    return 1u << (12u + (DWORD)mpsmax);
}

WASM_EXPORT DWORD nvme_cap_timeout_ms(QWORD cap) {
    BYTE to = (BYTE)((cap >> 24) & 0xFFu);
    return (DWORD)to * 500u;
}

/* VS (32-bit, offset 0x08) */
WASM_EXPORT DWORD nvme_vs_encode(WORD major, BYTE minor, BYTE tertiary) {
    return ((DWORD)major << 16) | ((DWORD)minor << 8) | (DWORD)tertiary;
}

WASM_EXPORT WORD nvme_vs_major(DWORD vs) {
    return (WORD)((vs >> 16) & 0xFFFFu);
}

WASM_EXPORT BYTE nvme_vs_minor(DWORD vs) {
    return (BYTE)((vs >> 8) & 0xFFu);
}

WASM_EXPORT BYTE nvme_vs_tertiary(DWORD vs) {
    return (BYTE)(vs & 0xFFu);
}

/* AQA (32-bit, offset 0x24) */
WASM_EXPORT DWORD nvme_aqa_encode(WORD asqs_zero_based, WORD acqs_zero_based) {
    return ((DWORD)(asqs_zero_based & 0x0FFFu)) |
           ((DWORD)(acqs_zero_based & 0x0FFFu) << 16);
}

WASM_EXPORT DWORD nvme_aqa_asq_entries(DWORD aqa) {
    return (aqa & 0x0FFFu) + 1u;
}

WASM_EXPORT DWORD nvme_aqa_acq_entries(DWORD aqa) {
    return ((aqa >> 16) & 0x0FFFu) + 1u;
}

WASM_EXPORT INT32 nvme_aqa_validate(DWORD aqa) {
    DWORD asq = nvme_aqa_asq_entries(aqa);
    DWORD acq = nvme_aqa_acq_entries(aqa);
    if ((aqa & 0xF000F000u) != 0u) {
        return NVME_ERR_BAD_FIELD;
    }
    if (asq < NVME_MIN_QUEUE_DEPTH || asq > NVME_ADMIN_MAX_DEPTH) {
        return NVME_ERR_BAD_DEPTH;
    }
    if (acq < NVME_MIN_QUEUE_DEPTH || acq > NVME_ADMIN_MAX_DEPTH) {
        return NVME_ERR_BAD_DEPTH;
    }
    return NVME_OK;
}

/* CC (32-bit, offset 0x14) */
WASM_EXPORT DWORD nvme_cc_encode(
    BYTE en,
    BYTE css,
    BYTE mps,
    BYTE ams,
    BYTE shn,
    BYTE iosqes,
    BYTE iocqes,
    BYTE crime
) {
    DWORD cc = 0u;
    cc |= (DWORD)(en & 0x01u);
    cc |= ((DWORD)(css & 0x07u) << 4);
    cc |= ((DWORD)(mps & 0x0Fu) << 7);
    cc |= ((DWORD)(ams & 0x07u) << 11);
    cc |= ((DWORD)(shn & 0x03u) << 14);
    cc |= ((DWORD)(iosqes & 0x0Fu) << 16);
    cc |= ((DWORD)(iocqes & 0x0Fu) << 20);
    cc |= ((DWORD)(crime & 0x01u) << 24);
    return cc;
}

WASM_EXPORT INT32 nvme_cc_decode(DWORD cc, NvmeCcInfo *out) {
    if (!out) {
        return NVME_ERR_NULL;
    }
    out->en     = (BYTE)(cc & 0x01u);
    out->css    = (BYTE)((cc >> 4) & 0x07u);
    out->mps    = (BYTE)((cc >> 7) & 0x0Fu);
    out->ams    = (BYTE)((cc >> 11) & 0x07u);
    out->shn    = (BYTE)((cc >> 14) & 0x03u);
    out->iosqes = (BYTE)((cc >> 16) & 0x0Fu);
    out->iocqes = (BYTE)((cc >> 20) & 0x0Fu);
    out->crime  = (BYTE)((cc >> 24) & 0x01u);
    return NVME_OK;
}

WASM_EXPORT DWORD nvme_cc_page_size_bytes(DWORD cc) {
    BYTE mps = (BYTE)((cc >> 7) & 0x0Fu);
    return 1u << (12u + (DWORD)mps);
}

WASM_EXPORT DWORD nvme_cc_iosqes_bytes(DWORD cc) {
    BYTE iosqes = (BYTE)((cc >> 16) & 0x0Fu);
    return 1u << (DWORD)iosqes;
}

WASM_EXPORT DWORD nvme_cc_iocqes_bytes(DWORD cc) {
    BYTE iocqes = (BYTE)((cc >> 20) & 0x0Fu);
    return 1u << (DWORD)iocqes;
}

WASM_EXPORT INT32 nvme_cc_validate(DWORD cc, QWORD cap) {
    BYTE mps = (BYTE)((cc >> 7) & 0x0Fu);
    BYTE mpsmin = (BYTE)((cap >> 48) & 0x0Fu);
    BYTE mpsmax = (BYTE)((cap >> 52) & 0x0Fu);
    BYTE shn = (BYTE)((cc >> 14) & 0x03u);
    BYTE iosqes = (BYTE)((cc >> 16) & 0x0Fu);
    BYTE iocqes = (BYTE)((cc >> 20) & 0x0Fu);
    if (mps < mpsmin || mps > mpsmax) {
        return NVME_ERR_BAD_FIELD;
    }
    if (shn == 3u) {
        return NVME_ERR_BAD_FIELD;
    }
    if ((cc & 0x01u) != 0u) {
        if (iosqes != 6u || iocqes != 4u) {
            return NVME_ERR_BAD_FIELD;
        }
    }
    return NVME_OK;
}

/* CSTS (32-bit, offset 0x1C) */
WASM_EXPORT DWORD nvme_csts_encode(
    BYTE rdy,
    BYTE cfs,
    BYTE shst,
    BYTE nssro,
    BYTE pp,
    BYTE st
) {
    DWORD csts = 0u;
    csts |= (DWORD)(rdy & 0x01u);
    csts |= ((DWORD)(cfs & 0x01u) << 1);
    csts |= ((DWORD)(shst & 0x03u) << 2);
    csts |= ((DWORD)(nssro & 0x01u) << 4);
    csts |= ((DWORD)(pp & 0x01u) << 5);
    csts |= ((DWORD)(st & 0x01u) << 6);
    return csts;
}

WASM_EXPORT INT32 nvme_csts_decode(DWORD csts, NvmeCstsInfo *out) {
    if (!out) {
        return NVME_ERR_NULL;
    }
    out->rdy      = (BYTE)(csts & 0x01u);
    out->cfs      = (BYTE)((csts >> 1) & 0x01u);
    out->shst     = (BYTE)((csts >> 2) & 0x03u);
    out->nssro    = (BYTE)((csts >> 4) & 0x01u);
    out->pp       = (BYTE)((csts >> 5) & 0x01u);
    out->st       = (BYTE)((csts >> 6) & 0x01u);
    out->reserved = 0u;
    return NVME_OK;
}

WASM_EXPORT BYTE nvme_csts_is_ready(DWORD csts) {
    return (BYTE)(csts & 0x01u);
}

WASM_EXPORT BYTE nvme_csts_is_fatal(DWORD csts) {
    return (BYTE)((csts >> 1) & 0x01u);
}

WASM_EXPORT const char *nvme_csts_shst_name(DWORD csts) {
    switch ((csts >> 2) & 0x03u) {
    case 0u: return "Normal operation";
    case 1u: return "Shutdown processing occurring";
    case 2u: return "Shutdown processing complete";
    default: return "Reserved";
    }
}

/* Doorbell offsets (Section 3.1.24 / 3.1.25) */
WASM_EXPORT DWORD nvme_sq_doorbell_offset(WORD qid, BYTE dstrd) {
    DWORD stride = 1u << (2u + (DWORD)(dstrd & 0x0Fu));
    return NVME_REG_DBS + ((DWORD)(2u * (DWORD)qid) * stride);
}

WASM_EXPORT DWORD nvme_cq_doorbell_offset(WORD qid, BYTE dstrd) {
    DWORD stride = 1u << (2u + (DWORD)(dstrd & 0x0Fu));
    return NVME_REG_DBS + ((DWORD)(2u * (DWORD)qid + 1u) * stride);
}

/* ---- NVMe Ring Queue State Machine ---- */

INTERNAL NvmeQueuePair *nvme_qp_get(INT32 handle) {
    if (handle < 0 || handle >= (INT32)NVME_MAX_QUEUE_PAIRS) {
        return (NvmeQueuePair *)0;
    }
    if (g_nvme_qpairs[handle].in_use == 0u) {
        return (NvmeQueuePair *)0;
    }
    return &g_nvme_qpairs[handle];
}

INTERNAL DWORD nvme_ring_next(DWORD idx, DWORD depth, BYTE *wrapped) {
    DWORD next = idx + 1u;
    if (next >= depth) {
        if (wrapped) {
            *wrapped = 1u;
        }
        return 0u;
    }
    if (wrapped) {
        *wrapped = 0u;
    }
    return next;
}

INTERNAL DWORD nvme_ring_used(DWORD head, DWORD tail, DWORD depth) {
    if (tail >= head) {
        return tail - head;
    }
    return depth - (head - tail);
}

WASM_EXPORT void nvme_qpool_reset_all(void) {
    nvme_zero(g_nvme_qpairs, sizeof(g_nvme_qpairs));
}

WASM_EXPORT INT32 nvme_qpair_init(
    WORD qid,
    DWORD sq_depth,
    DWORD cq_depth,
    BYTE irq_enabled,
    WORD cq_iv,
    QWORD sq_base_addr,
    QWORD cq_base_addr
) {
    INT32 slot = -1;
    DWORD i;
    NvmeQueuePair *qp;
    DWORD max_depth = (qid == 0u) ? NVME_ADMIN_MAX_DEPTH : NVME_MAX_QUEUE_DEPTH;

    if (sq_depth < NVME_MIN_QUEUE_DEPTH || sq_depth > max_depth) {
        return NVME_ERR_BAD_DEPTH;
    }
    if (cq_depth < NVME_MIN_QUEUE_DEPTH || cq_depth > max_depth) {
        return NVME_ERR_BAD_DEPTH;
    }
    for (i = 0u; i < NVME_MAX_QUEUE_PAIRS; i++) {
        if (g_nvme_qpairs[i].in_use != 0u && g_nvme_qpairs[i].qid == qid) {
            return NVME_ERR_BAD_QID;
        }
        if (slot < 0 && g_nvme_qpairs[i].in_use == 0u) {
            slot = (INT32)i;
        }
    }
    if (slot < 0) {
        return NVME_ERR_NO_QUEUE;
    }
    qp = &g_nvme_qpairs[slot];
    nvme_zero(qp, sizeof(NvmeQueuePair));
    qp->in_use        = 1u;
    qp->is_admin      = (qid == 0u) ? 1u : 0u;
    qp->qid           = qid;
    qp->cq_iv         = cq_iv;
    qp->irq_enabled   = irq_enabled ? 1u : 0u;
    qp->sq_depth      = sq_depth;
    qp->cq_depth      = cq_depth;
    qp->cq_prod_phase = 1u; /* NVMe initial phase tag is 1 */
    qp->cq_cons_phase = 1u;
    qp->sq_base_addr  = sq_base_addr;
    qp->cq_base_addr  = cq_base_addr;
    return slot;
}

WASM_EXPORT INT32 nvme_qpair_reset(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    qp->sq_head       = 0u;
    qp->sq_tail       = 0u;
    qp->sq_db_tail    = 0u;
    qp->cq_head       = 0u;
    qp->cq_tail       = 0u;
    qp->cq_db_head    = 0u;
    qp->cq_prod_phase = 1u;
    qp->cq_cons_phase = 1u;
    qp->sq_submitted  = 0u;
    qp->sq_consumed   = 0u;
    qp->sq_wraps      = 0u;
    qp->cq_posted     = 0u;
    qp->cq_reaped     = 0u;
    qp->cq_wraps      = 0u;
    return NVME_OK;
}

WASM_EXPORT INT32 nvme_qpair_free(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    nvme_zero(qp, sizeof(NvmeQueuePair));
    return NVME_OK;
}

WASM_EXPORT INT32 nvme_qpair_find_by_qid(WORD qid) {
    DWORD i;
    for (i = 0u; i < NVME_MAX_QUEUE_PAIRS; i++) {
        if (g_nvme_qpairs[i].in_use != 0u && g_nvme_qpairs[i].qid == qid) {
            return (INT32)i;
        }
    }
    return NVME_ERR_NOT_FOUND;
}

/* SQ operations */

WASM_EXPORT INT32 nvme_qpair_sq_pending(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    return (INT32)nvme_ring_used(qp->sq_head, qp->sq_tail, qp->sq_depth);
}

WASM_EXPORT INT32 nvme_qpair_sq_free_slots(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    DWORD used;
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    used = nvme_ring_used(qp->sq_head, qp->sq_tail, qp->sq_depth);
    return (INT32)((qp->sq_depth - 1u) - used);
}

WASM_EXPORT INT32 nvme_qpair_sq_is_full(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    DWORD next;
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    next = nvme_ring_next(qp->sq_tail, qp->sq_depth, (BYTE *)0);
    return (next == qp->sq_head) ? 1 : 0;
}

WASM_EXPORT INT32 nvme_qpair_sq_is_empty(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    return (qp->sq_head == qp->sq_tail) ? 1 : 0;
}

/* Reserve the current SQ tail slot and advance tail (returns slot index) */
WASM_EXPORT INT32 nvme_qpair_sq_push_slot(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    BYTE wrapped = 0u;
    DWORD slot;
    DWORD next;
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    next = nvme_ring_next(qp->sq_tail, qp->sq_depth, &wrapped);
    if (next == qp->sq_head) {
        return NVME_ERR_FULL;
    }
    slot = qp->sq_tail;
    qp->sq_tail = next;
    qp->sq_db_tail = next;
    qp->sq_submitted++;
    if (wrapped != 0u) {
        qp->sq_wraps++;
    }
    return (INT32)slot;
}

/* Controller fetches the current SQ head slot and advances head */
WASM_EXPORT INT32 nvme_qpair_sq_pop_slot(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    DWORD slot;
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    if (qp->sq_head == qp->sq_tail) {
        return NVME_ERR_EMPTY;
    }
    slot = qp->sq_head;
    qp->sq_head = nvme_ring_next(qp->sq_head, qp->sq_depth, (BYTE *)0);
    qp->sq_consumed++;
    return (INT32)slot;
}

/* Host doorbell write for SQ tail */
WASM_EXPORT INT32 nvme_qpair_sq_set_tail_db(INT32 handle, DWORD new_tail) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    if (new_tail >= qp->sq_depth) {
        return NVME_ERR_PARAM;
    }
    if (new_tail < qp->sq_tail) {
        qp->sq_wraps++;
    }
    qp->sq_tail = new_tail;
    qp->sq_db_tail = new_tail;
    return NVME_OK;
}

/* CQ operations */

WASM_EXPORT INT32 nvme_qpair_cq_pending(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    return (INT32)nvme_ring_used(qp->cq_head, qp->cq_tail, qp->cq_depth);
}

WASM_EXPORT INT32 nvme_qpair_cq_free_slots(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    DWORD used;
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    used = nvme_ring_used(qp->cq_head, qp->cq_tail, qp->cq_depth);
    return (INT32)((qp->cq_depth - 1u) - used);
}

WASM_EXPORT INT32 nvme_qpair_cq_is_full(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    DWORD next;
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    next = nvme_ring_next(qp->cq_tail, qp->cq_depth, (BYTE *)0);
    return (next == qp->cq_head) ? 1 : 0;
}

WASM_EXPORT INT32 nvme_qpair_cq_is_empty(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    return (qp->cq_head == qp->cq_tail) ? 1 : 0;
}

WASM_EXPORT INT32 nvme_qpair_cq_prod_phase(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    return (INT32)qp->cq_prod_phase;
}

WASM_EXPORT INT32 nvme_qpair_cq_cons_phase(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    return (INT32)qp->cq_cons_phase;
}

/*
 * Controller allocates the next CQ tail slot.
 * If out_phase is non-null, stores the phase bit the controller must write
 * into this CQE before advancing the tail. When tail wraps, cq_prod_phase flips.
 */
WASM_EXPORT INT32 nvme_qpair_cq_post_slot(INT32 handle, BYTE *out_phase) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    BYTE wrapped = 0u;
    DWORD slot;
    DWORD next;
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    next = nvme_ring_next(qp->cq_tail, qp->cq_depth, &wrapped);
    if (next == qp->cq_head) {
        return NVME_ERR_FULL;
    }
    slot = qp->cq_tail;
    if (out_phase) {
        *out_phase = qp->cq_prod_phase;
    }
    qp->cq_tail = next;
    qp->cq_posted++;
    if (wrapped != 0u) {
        qp->cq_prod_phase ^= 1u;
        qp->cq_wraps++;
    }
    return (INT32)slot;
}

/*
 * Host consumes the current CQ head slot. When head wraps, cq_cons_phase flips.
 */
WASM_EXPORT INT32 nvme_qpair_cq_pop_slot(INT32 handle) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    BYTE wrapped = 0u;
    DWORD slot;
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    if (qp->cq_head == qp->cq_tail) {
        return NVME_ERR_EMPTY;
    }
    slot = qp->cq_head;
    qp->cq_head = nvme_ring_next(qp->cq_head, qp->cq_depth, &wrapped);
    qp->cq_db_head = qp->cq_head;
    qp->cq_reaped++;
    if (wrapped != 0u) {
        qp->cq_cons_phase ^= 1u;
    }
    return (INT32)slot;
}

/* Host doorbell write for CQ head */
WASM_EXPORT INT32 nvme_qpair_cq_set_head_db(INT32 handle, DWORD new_head) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    if (new_head >= qp->cq_depth) {
        return NVME_ERR_PARAM;
    }
    if (new_head < qp->cq_head) {
        qp->cq_cons_phase ^= 1u;
    }
    qp->cq_head = new_head;
    qp->cq_db_head = new_head;
    return NVME_OK;
}

/* ---- Direct ring-buffer SQE/CQE operations ---- */

WASM_EXPORT INT32 nvme_qpair_sq_submit_buf(
    INT32 handle,
    BYTE *sq_ring_buf,
    const BYTE *sqe64
) {
    INT32 slot;
    if (!sq_ring_buf || !sqe64) {
        return NVME_ERR_NULL;
    }
    slot = nvme_qpair_sq_push_slot(handle);
    if (slot < 0) {
        return slot;
    }
    nvme_copy(sq_ring_buf + ((DWORD)slot * NVME_SQE_SIZE), sqe64, NVME_SQE_SIZE);
    return slot;
}

WASM_EXPORT INT32 nvme_qpair_sq_fetch_buf(
    INT32 handle,
    const BYTE *sq_ring_buf,
    BYTE *out_sqe64
) {
    INT32 slot;
    if (!sq_ring_buf || !out_sqe64) {
        return NVME_ERR_NULL;
    }
    slot = nvme_qpair_sq_pop_slot(handle);
    if (slot < 0) {
        return slot;
    }
    nvme_copy(out_sqe64, sq_ring_buf + ((DWORD)slot * NVME_SQE_SIZE), NVME_SQE_SIZE);
    return slot;
}

WASM_EXPORT INT32 nvme_qpair_cq_complete_buf(
    INT32 handle,
    BYTE *cq_ring_buf,
    DWORD dw0,
    DWORD dw1,
    WORD cid,
    BYTE sct,
    BYTE sc
) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    BYTE phase = 0u;
    INT32 slot;
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    if (!cq_ring_buf) {
        return NVME_ERR_NULL;
    }
    slot = nvme_qpair_cq_post_slot(handle, &phase);
    if (slot < 0) {
        return slot;
    }
    return nvme_cqe_encode_simple(
        cq_ring_buf + ((DWORD)slot * NVME_CQE_SIZE),
        dw0, dw1, (WORD)qp->sq_head, qp->qid, cid, phase, sct, sc
    ) == NVME_OK ? slot : NVME_ERR_PARAM;
}

WASM_EXPORT INT32 nvme_qpair_cq_reap_buf(
    INT32 handle,
    const BYTE *cq_ring_buf,
    BYTE *out_cqe16
) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    const BYTE *entry;
    BYTE wrapped = 0u;
    DWORD slot;
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    if (!cq_ring_buf || !out_cqe16) {
        return NVME_ERR_NULL;
    }
    slot = qp->cq_head;
    entry = cq_ring_buf + (slot * NVME_CQE_SIZE);
    if (nvme_cqe_get_phase(entry) != qp->cq_cons_phase) {
        return NVME_ERR_PHASE;
    }
    nvme_copy(out_cqe16, entry, NVME_CQE_SIZE);
    qp->cq_head = nvme_ring_next(qp->cq_head, qp->cq_depth, &wrapped);
    qp->cq_db_head = qp->cq_head;
    qp->cq_reaped++;
    if (wrapped != 0u) {
        qp->cq_cons_phase ^= 1u;
    }
    return (INT32)slot;
}

WASM_EXPORT INT32 nvme_qpair_get_state(INT32 handle, NvmeQueuePair *out) {
    NvmeQueuePair *qp = nvme_qp_get(handle);
    if (!qp) {
        return NVME_ERR_NO_QUEUE;
    }
    if (!out) {
        return NVME_ERR_NULL;
    }
    nvme_copy(out, qp, sizeof(NvmeQueuePair));
    return NVME_OK;
}
