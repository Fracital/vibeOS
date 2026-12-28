/*
 * Standalone freestanding wasm32 SCSI CDB (6/10/12/16-byte) codec,
 * Fixed/Descriptor Sense Data encoder/decoder, response builders, and
 * standard opcode / sense key / ASC+ASCQ lookup tables.
 *
 * Specifications & origins:
 *   - INCITS 408 / T10 SPC-4 (SCSI Primary Commands - 4):
 *       Section 4.2.5  Command Descriptor Blocks (6/10/12/16-byte & variable 0x7F)
 *       Section 4.5.2  Descriptor format sense data (0x72 / 0x73)
 *       Section 4.5.3  Fixed format sense data (0x70 / 0x71)
 *       Section 4.5.6  Sense key and sense code definitions
 *       Section 6.4.2  Standard INQUIRY data (36 bytes)
 *       Section 6.11   MODE SENSE(6) (0x1A) / Section 6.12 MODE SENSE(10) (0x5A)
 *       Section 6.27   REQUEST SENSE (0x03)
 *       Section 6.36   TEST UNIT READY (0x00)
 *   - INCITS 405 / T10 SBC-3 (SCSI Block Commands - 3):
 *       Section 5.10   READ(10) (0x28) / Section 5.12 READ(16) (0x88)
 *       Section 5.15   READ CAPACITY(10) (0x25, 8-byte response)
 *       Section 5.16   READ CAPACITY(16) (0x9E/0x10, 32-byte response)
 *       Section 5.20   SYNCHRONIZE CACHE(10) (0x35)
 *       Section 5.29   WRITE(10) (0x2A) / Section 5.31 WRITE(16) (0x8A)
 *   - INCITS 401 / T10 MMC-5 (Multi-Media Commands - 5):
 *       Standard CD/DVD/BD opcodes and peripheral device types
 *   - INCITS 447 / T10 SAM-4 (SCSI Architecture Model - 4):
 *       Section 5.3    Status codes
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

#define SCSI_MODULE_VERSION             0x00040000u /* SPC-4 */
#define SCSI_SCRATCH_SIZE               4096u
#define SCSI_OUT_SIZE                   4096u

static BYTE g_scsi_scratch[SCSI_SCRATCH_SIZE];
static BYTE g_scsi_out[SCSI_OUT_SIZE];

/* ---- Status / error codes ---- */

#define SCSI_OK                         0
#define SCSI_ERR_NULL                   (-1)
#define SCSI_ERR_SIZE                   (-2)
#define SCSI_ERR_BAD_OPCODE             (-3)
#define SCSI_ERR_BAD_PARAM              (-4)
#define SCSI_ERR_BAD_RESP_CODE          (-5)
#define SCSI_ERR_BAD_SERVICE_ACTION     (-6)

/* ---- CDB lengths ---- */

#define SCSI_CDB_LEN_6                  6u
#define SCSI_CDB_LEN_10                 10u
#define SCSI_CDB_LEN_12                 12u
#define SCSI_CDB_LEN_16                 16u
#define SCSI_CDB_VAR_MIN_LEN            8u

/* ---- Standard opcodes (SPC-4 / SBC-3 / MMC-5) ---- */

#define SCSI_OP_TEST_UNIT_READY         0x00u
#define SCSI_OP_REZERO_UNIT             0x01u
#define SCSI_OP_REQUEST_SENSE           0x03u
#define SCSI_OP_FORMAT_UNIT             0x04u
#define SCSI_OP_READ_BLOCK_LIMITS       0x05u
#define SCSI_OP_READ_6                  0x08u
#define SCSI_OP_WRITE_6                 0x0Au
#define SCSI_OP_SEEK_6                  0x0Bu
#define SCSI_OP_INQUIRY                 0x12u
#define SCSI_OP_VERIFY_6                0x13u
#define SCSI_OP_MODE_SELECT_6           0x15u
#define SCSI_OP_RESERVE_6               0x16u
#define SCSI_OP_RELEASE_6               0x17u
#define SCSI_OP_MODE_SENSE_6            0x1Au
#define SCSI_OP_START_STOP_UNIT         0x1Bu
#define SCSI_OP_RECV_DIAG_RESULTS       0x1Cu
#define SCSI_OP_SEND_DIAGNOSTIC         0x1Du
#define SCSI_OP_PREVENT_ALLOW_MEDIUM    0x1Eu
#define SCSI_OP_READ_FORMAT_CAPS        0x23u
#define SCSI_OP_READ_CAPACITY_10        0x25u
#define SCSI_OP_READ_10                 0x28u
#define SCSI_OP_WRITE_10                0x2Au
#define SCSI_OP_SEEK_10                 0x2Bu
#define SCSI_OP_WRITE_AND_VERIFY_10     0x2Eu
#define SCSI_OP_VERIFY_10               0x2Fu
#define SCSI_OP_SYNCHRONIZE_CACHE_10    0x35u
#define SCSI_OP_READ_DEFECT_DATA_10     0x37u
#define SCSI_OP_WRITE_BUFFER            0x3Bu
#define SCSI_OP_READ_BUFFER             0x3Cu
#define SCSI_OP_READ_LONG_10            0x3Eu
#define SCSI_OP_WRITE_LONG_10           0x3Fu
#define SCSI_OP_UNMAP                   0x42u
#define SCSI_OP_READ_TOC_PMA_ATIP       0x43u
#define SCSI_OP_GET_CONFIGURATION       0x46u
#define SCSI_OP_GET_EVENT_STATUS        0x4Au
#define SCSI_OP_READ_DISC_INFO          0x51u
#define SCSI_OP_READ_TRACK_INFO         0x52u
#define SCSI_OP_MODE_SELECT_10          0x55u
#define SCSI_OP_RESERVE_10              0x56u
#define SCSI_OP_RELEASE_10              0x57u
#define SCSI_OP_MODE_SENSE_10           0x5Au
#define SCSI_OP_CLOSE_TRACK_SESSION     0x5Bu
#define SCSI_OP_READ_BUFFER_CAPACITY    0x5Cu
#define SCSI_OP_PERSISTENT_RESERVE_IN   0x5Eu
#define SCSI_OP_PERSISTENT_RESERVE_OUT  0x5Fu
#define SCSI_OP_VAR_LEN_CDB             0x7Fu
#define SCSI_OP_READ_16                 0x88u
#define SCSI_OP_COMPARE_AND_WRITE       0x89u
#define SCSI_OP_WRITE_16                0x8Au
#define SCSI_OP_WRITE_AND_VERIFY_16     0x8Eu
#define SCSI_OP_VERIFY_16               0x8Fu
#define SCSI_OP_SYNCHRONIZE_CACHE_16    0x91u
#define SCSI_OP_WRITE_SAME_16           0x93u
#define SCSI_OP_SERVICE_ACTION_IN_16    0x9Eu
#define SCSI_OP_SERVICE_ACTION_OUT_16   0x9Fu
#define SCSI_OP_REPORT_LUNS             0xA0u
#define SCSI_OP_MAINTENANCE_IN          0xA3u
#define SCSI_OP_MAINTENANCE_OUT         0xA4u
#define SCSI_OP_SECURITY_PROTOCOL_IN    0xA2u
#define SCSI_OP_SECURITY_PROTOCOL_OUT   0xB5u
#define SCSI_OP_READ_12                 0xA8u
#define SCSI_OP_WRITE_12                0xAAu
#define SCSI_OP_GET_PERFORMANCE         0xACu
#define SCSI_OP_READ_DVD_STRUCTURE      0xADu
#define SCSI_OP_VERIFY_12               0xAFu
#define SCSI_OP_SET_CD_SPEED            0xBBu
#define SCSI_OP_READ_CD                 0xBEu

/* Service actions for 0x9E (SERVICE ACTION IN(16)) */
#define SCSI_SA_READ_CAPACITY_16        0x10u
#define SCSI_SA_GET_LBA_STATUS          0x12u

/* ---- Response sizes ---- */

#define SCSI_INQUIRY_STD_LEN            36u
#define SCSI_READ_CAP10_RESP_LEN        8u
#define SCSI_READ_CAP16_RESP_LEN        32u
#define SCSI_SENSE_FIXED_LEN            18u
#define SCSI_SENSE_DESC_HDR_LEN         8u
#define SCSI_SENSE_DESC_INFO_LEN        12u
#define SCSI_SENSE_DESC_CMDINFO_LEN     12u

/* ---- Sense response codes ---- */

#define SCSI_SENSE_FIXED_CURRENT        0x70u
#define SCSI_SENSE_FIXED_DEFERRED       0x71u
#define SCSI_SENSE_DESC_CURRENT         0x72u
#define SCSI_SENSE_DESC_DEFERRED        0x73u

/* Sense descriptor types (SPC-4 Table 26) */
#define SCSI_SENSE_DESC_TYPE_INFO       0x00u
#define SCSI_SENSE_DESC_TYPE_CMDINFO    0x01u

/* Sense keys (SPC-4 Table 42) */
#define SCSI_SK_NO_SENSE                0x00u
#define SCSI_SK_RECOVERED_ERROR         0x01u
#define SCSI_SK_NOT_READY               0x02u
#define SCSI_SK_MEDIUM_ERROR            0x03u
#define SCSI_SK_HARDWARE_ERROR          0x04u
#define SCSI_SK_ILLEGAL_REQUEST         0x05u
#define SCSI_SK_UNIT_ATTENTION          0x06u
#define SCSI_SK_DATA_PROTECT            0x07u
#define SCSI_SK_BLANK_CHECK             0x08u
#define SCSI_SK_VENDOR_SPECIFIC         0x09u
#define SCSI_SK_COPY_ABORTED            0x0Au
#define SCSI_SK_ABORTED_COMMAND         0x0Bu
#define SCSI_SK_VOLUME_OVERFLOW         0x0Du
#define SCSI_SK_MISCOMPARE              0x0Eu

/* ---- Freestanding memory helpers (no libc imports) ---- */

INTERNAL void scsi_zero(BYTE *dst, DWORD len) {
    volatile BYTE *v = (volatile BYTE *)dst;
    for (DWORD i = 0; i < len; i++) {
        v[i] = 0u;
    }
}

INTERNAL void scsi_copy_ascii_padded(BYTE *dst, DWORD width, const BYTE *src, DWORD src_len) {
    volatile BYTE *v = (volatile BYTE *)dst;
    DWORD i;
    DWORD n = (src != NULL && src_len < width) ? src_len : (src != NULL ? width : 0u);
    for (i = 0; i < n; i++) {
        BYTE c = src[i];
        if (c == 0u) {
            break;
        }
        v[i] = (c >= 0x20u && c <= 0x7Eu) ? c : (BYTE)' ';
    }
    for (; i < width; i++) {
        v[i] = (BYTE)' ';
    }
}

INTERNAL void write_be16(BYTE *p, WORD val) {
    p[0] = (BYTE)((val >> 8) & 0xFFu);
    p[1] = (BYTE)(val & 0xFFu);
}

INTERNAL void write_be32(BYTE *p, DWORD val) {
    p[0] = (BYTE)((val >> 24) & 0xFFu);
    p[1] = (BYTE)((val >> 16) & 0xFFu);
    p[2] = (BYTE)((val >> 8) & 0xFFu);
    p[3] = (BYTE)(val & 0xFFu);
}

INTERNAL void write_be64(BYTE *p, QWORD val) {
    write_be32(p, (DWORD)(val >> 32));
    write_be32(p + 4, (DWORD)(val & 0xFFFFFFFFu));
}

INTERNAL WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL QWORD read_be64(const BYTE *p) {
    return ((QWORD)read_be32(p) << 32) | (QWORD)read_be32(p + 4);
}

/* ---- Module info & static buffer accessors ---- */

WASM_EXPORT DWORD scsi_get_version(void) {
    return SCSI_MODULE_VERSION;
}

WASM_EXPORT BYTE *scsi_scratch_ptr(void) {
    return g_scsi_scratch;
}

WASM_EXPORT DWORD scsi_scratch_size(void) {
    return SCSI_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *scsi_out_ptr(void) {
    return g_scsi_out;
}

WASM_EXPORT DWORD scsi_out_size(void) {
    return SCSI_OUT_SIZE;
}

WASM_EXPORT DWORD scsi_str_len(const BYTE *s) {
    DWORD n = 0;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != 0u) {
        n++;
    }
    return n;
}

/* ---- CDB length classification (SPC-4 Section 4.2.5.1) ---- */

WASM_EXPORT DWORD scsi_cdb_group(BYTE opcode) {
    return (DWORD)(opcode >> 5);
}

WASM_EXPORT DWORD scsi_cdb_len_from_opcode(BYTE opcode) {
    switch (opcode >> 5) {
    case 0u: return SCSI_CDB_LEN_6;   /* 0x00..0x1F */
    case 1u: return SCSI_CDB_LEN_10;  /* 0x20..0x3F */
    case 2u: return SCSI_CDB_LEN_10;  /* 0x40..0x5F */
    case 4u: return SCSI_CDB_LEN_16;  /* 0x80..0x9F */
    case 5u: return SCSI_CDB_LEN_12;  /* 0xA0..0xBF */
    default: return 0u;               /* 0x60..0x7F reserved/var, 0xC0..0xFF vendor */
    }
}

WASM_EXPORT DWORD scsi_cdb_len_from_buf(const BYTE *cdb, DWORD avail) {
    BYTE op;
    if (cdb == NULL || avail == 0u) {
        return 0u;
    }
    op = cdb[0];
    if (op == SCSI_OP_VAR_LEN_CDB) {
        if (avail < SCSI_CDB_VAR_MIN_LEN) {
            return 0u;
        }
        return (DWORD)8u + (DWORD)cdb[7];
    }
    return scsi_cdb_len_from_opcode(op);
}

/* ---- TEST UNIT READY (0x00, 6 bytes) ---- */

WASM_EXPORT INT32 scsi_build_tur(BYTE *cdb, DWORD cap, BYTE control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_CDB_LEN_6) return SCSI_ERR_SIZE;
    scsi_zero(cdb, SCSI_CDB_LEN_6);
    cdb[0] = SCSI_OP_TEST_UNIT_READY;
    cdb[5] = control;
    return (INT32)SCSI_CDB_LEN_6;
}

WASM_EXPORT INT32 scsi_parse_tur(const BYTE *cdb, DWORD len, BYTE *out_control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_CDB_LEN_6) return SCSI_ERR_SIZE;
    if (cdb[0] != SCSI_OP_TEST_UNIT_READY) return SCSI_ERR_BAD_OPCODE;
    if (out_control != NULL) *out_control = cdb[5];
    return SCSI_OK;
}

/* ---- REQUEST SENSE (0x03, 6 bytes) ---- */

WASM_EXPORT INT32 scsi_build_request_sense(BYTE *cdb, DWORD cap,
                                           BYTE desc, BYTE alloc_len, BYTE control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_CDB_LEN_6) return SCSI_ERR_SIZE;
    scsi_zero(cdb, SCSI_CDB_LEN_6);
    cdb[0] = SCSI_OP_REQUEST_SENSE;
    cdb[1] = (BYTE)(desc & 0x01u);
    cdb[4] = alloc_len;
    cdb[5] = control;
    return (INT32)SCSI_CDB_LEN_6;
}

WASM_EXPORT INT32 scsi_parse_request_sense(const BYTE *cdb, DWORD len,
                                           BYTE *out_desc, BYTE *out_alloc_len,
                                           BYTE *out_control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_CDB_LEN_6) return SCSI_ERR_SIZE;
    if (cdb[0] != SCSI_OP_REQUEST_SENSE) return SCSI_ERR_BAD_OPCODE;
    if (out_desc != NULL) *out_desc = (BYTE)(cdb[1] & 0x01u);
    if (out_alloc_len != NULL) *out_alloc_len = cdb[4];
    if (out_control != NULL) *out_control = cdb[5];
    return SCSI_OK;
}

/* ---- INQUIRY (0x12, 6 bytes) & 36-byte standard response ---- */

WASM_EXPORT INT32 scsi_build_inquiry(BYTE *cdb, DWORD cap,
                                     BYTE evpd, BYTE page_code,
                                     WORD alloc_len, BYTE control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_CDB_LEN_6) return SCSI_ERR_SIZE;
    scsi_zero(cdb, SCSI_CDB_LEN_6);
    cdb[0] = SCSI_OP_INQUIRY;
    cdb[1] = (BYTE)(evpd & 0x01u);
    cdb[2] = page_code;
    write_be16(cdb + 3, alloc_len);
    cdb[5] = control;
    return (INT32)SCSI_CDB_LEN_6;
}

WASM_EXPORT INT32 scsi_parse_inquiry(const BYTE *cdb, DWORD len,
                                     BYTE *out_evpd, BYTE *out_page_code,
                                     WORD *out_alloc_len, BYTE *out_control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_CDB_LEN_6) return SCSI_ERR_SIZE;
    if (cdb[0] != SCSI_OP_INQUIRY) return SCSI_ERR_BAD_OPCODE;
    if (out_evpd != NULL) *out_evpd = (BYTE)(cdb[1] & 0x01u);
    if (out_page_code != NULL) *out_page_code = cdb[2];
    if (out_alloc_len != NULL) *out_alloc_len = read_be16(cdb + 3);
    if (out_control != NULL) *out_control = cdb[5];
    return SCSI_OK;
}

WASM_EXPORT INT32 scsi_build_inquiry_std_resp(BYTE *buf, DWORD cap,
                                              BYTE dev_type, BYTE removable,
                                              BYTE version, BYTE flags_b7,
                                              const BYTE *vendor, DWORD vendor_len,
                                              const BYTE *product, DWORD product_len,
                                              const BYTE *rev, DWORD rev_len) {
    if (buf == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_INQUIRY_STD_LEN) return SCSI_ERR_SIZE;
    scsi_zero(buf, SCSI_INQUIRY_STD_LEN);
    buf[0] = (BYTE)(dev_type & 0x1Fu);       /* PQ=0 (connected), PDT=dev_type */
    buf[1] = removable ? 0x80u : 0x00u;      /* RMB bit 7 */
    buf[2] = version;                        /* e.g. 0x05 SPC-3, 0x06 SPC-4 */
    buf[3] = 0x02u;                          /* Response Data Format = 2 (SPC) */
    buf[4] = (BYTE)(SCSI_INQUIRY_STD_LEN - 5u); /* Additional Length = 31 */
    buf[7] = flags_b7;                       /* e.g. 0x02 = CMDQUE */
    scsi_copy_ascii_padded(buf + 8,  8u,  vendor,  vendor_len);
    scsi_copy_ascii_padded(buf + 16, 16u, product, product_len);
    scsi_copy_ascii_padded(buf + 32, 4u,  rev,     rev_len);
    return (INT32)SCSI_INQUIRY_STD_LEN;
}

WASM_EXPORT INT32 scsi_parse_inquiry_std_resp(const BYTE *buf, DWORD len,
                                              BYTE *out_pq, BYTE *out_dev_type,
                                              BYTE *out_rmb, BYTE *out_version,
                                              BYTE *out_rdf, BYTE *out_add_len,
                                              BYTE *out_flags_b7) {
    if (buf == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_INQUIRY_STD_LEN) return SCSI_ERR_SIZE;
    if (out_pq != NULL)       *out_pq = (BYTE)((buf[0] >> 5) & 0x07u);
    if (out_dev_type != NULL) *out_dev_type = (BYTE)(buf[0] & 0x1Fu);
    if (out_rmb != NULL)      *out_rmb = (BYTE)((buf[1] >> 7) & 0x01u);
    if (out_version != NULL)  *out_version = buf[2];
    if (out_rdf != NULL)      *out_rdf = (BYTE)(buf[3] & 0x0Fu);
    if (out_add_len != NULL)  *out_add_len = buf[4];
    if (out_flags_b7 != NULL) *out_flags_b7 = buf[7];
    return SCSI_OK;
}

/* ---- MODE SENSE(6) (0x1A, 6 bytes) ---- */

WASM_EXPORT INT32 scsi_build_mode_sense6(BYTE *cdb, DWORD cap,
                                         BYTE dbd, BYTE pc,
                                         BYTE page_code, BYTE subpage_code,
                                         BYTE alloc_len, BYTE control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_CDB_LEN_6) return SCSI_ERR_SIZE;
    scsi_zero(cdb, SCSI_CDB_LEN_6);
    cdb[0] = SCSI_OP_MODE_SENSE_6;
    cdb[1] = (BYTE)((dbd & 0x01u) << 3);
    cdb[2] = (BYTE)(((pc & 0x03u) << 6) | (page_code & 0x3Fu));
    cdb[3] = subpage_code;
    cdb[4] = alloc_len;
    cdb[5] = control;
    return (INT32)SCSI_CDB_LEN_6;
}

WASM_EXPORT INT32 scsi_parse_mode_sense6(const BYTE *cdb, DWORD len,
                                         BYTE *out_dbd, BYTE *out_pc,
                                         BYTE *out_page_code, BYTE *out_subpage_code,
                                         BYTE *out_alloc_len, BYTE *out_control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_CDB_LEN_6) return SCSI_ERR_SIZE;
    if (cdb[0] != SCSI_OP_MODE_SENSE_6) return SCSI_ERR_BAD_OPCODE;
    if (out_dbd != NULL)          *out_dbd = (BYTE)((cdb[1] >> 3) & 0x01u);
    if (out_pc != NULL)           *out_pc = (BYTE)((cdb[2] >> 6) & 0x03u);
    if (out_page_code != NULL)    *out_page_code = (BYTE)(cdb[2] & 0x3Fu);
    if (out_subpage_code != NULL) *out_subpage_code = cdb[3];
    if (out_alloc_len != NULL)    *out_alloc_len = cdb[4];
    if (out_control != NULL)      *out_control = cdb[5];
    return SCSI_OK;
}

/* ---- MODE SENSE(10) (0x5A, 10 bytes) ---- */

WASM_EXPORT INT32 scsi_build_mode_sense10(BYTE *cdb, DWORD cap,
                                          BYTE llbaa, BYTE dbd, BYTE pc,
                                          BYTE page_code, BYTE subpage_code,
                                          WORD alloc_len, BYTE control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_CDB_LEN_10) return SCSI_ERR_SIZE;
    scsi_zero(cdb, SCSI_CDB_LEN_10);
    cdb[0] = SCSI_OP_MODE_SENSE_10;
    cdb[1] = (BYTE)(((llbaa & 0x01u) << 4) | ((dbd & 0x01u) << 3));
    cdb[2] = (BYTE)(((pc & 0x03u) << 6) | (page_code & 0x3Fu));
    cdb[3] = subpage_code;
    write_be16(cdb + 7, alloc_len);
    cdb[9] = control;
    return (INT32)SCSI_CDB_LEN_10;
}

WASM_EXPORT INT32 scsi_parse_mode_sense10(const BYTE *cdb, DWORD len,
                                          BYTE *out_llbaa, BYTE *out_dbd, BYTE *out_pc,
                                          BYTE *out_page_code, BYTE *out_subpage_code,
                                          WORD *out_alloc_len, BYTE *out_control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_CDB_LEN_10) return SCSI_ERR_SIZE;
    if (cdb[0] != SCSI_OP_MODE_SENSE_10) return SCSI_ERR_BAD_OPCODE;
    if (out_llbaa != NULL)        *out_llbaa = (BYTE)((cdb[1] >> 4) & 0x01u);
    if (out_dbd != NULL)          *out_dbd = (BYTE)((cdb[1] >> 3) & 0x01u);
    if (out_pc != NULL)           *out_pc = (BYTE)((cdb[2] >> 6) & 0x03u);
    if (out_page_code != NULL)    *out_page_code = (BYTE)(cdb[2] & 0x3Fu);
    if (out_subpage_code != NULL) *out_subpage_code = cdb[3];
    if (out_alloc_len != NULL)    *out_alloc_len = read_be16(cdb + 7);
    if (out_control != NULL)      *out_control = cdb[9];
    return SCSI_OK;
}

/* ---- READ CAPACITY(10) (0x25, 10 bytes) & 8-byte response ---- */

WASM_EXPORT INT32 scsi_build_read_capacity10(BYTE *cdb, DWORD cap,
                                             DWORD lba, BYTE pmi, BYTE control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_CDB_LEN_10) return SCSI_ERR_SIZE;
    scsi_zero(cdb, SCSI_CDB_LEN_10);
    cdb[0] = SCSI_OP_READ_CAPACITY_10;
    write_be32(cdb + 2, lba);
    cdb[8] = (BYTE)(pmi & 0x01u);
    cdb[9] = control;
    return (INT32)SCSI_CDB_LEN_10;
}

WASM_EXPORT INT32 scsi_parse_read_capacity10(const BYTE *cdb, DWORD len,
                                             DWORD *out_lba, BYTE *out_pmi,
                                             BYTE *out_control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_CDB_LEN_10) return SCSI_ERR_SIZE;
    if (cdb[0] != SCSI_OP_READ_CAPACITY_10) return SCSI_ERR_BAD_OPCODE;
    if (out_lba != NULL)     *out_lba = read_be32(cdb + 2);
    if (out_pmi != NULL)     *out_pmi = (BYTE)(cdb[8] & 0x01u);
    if (out_control != NULL) *out_control = cdb[9];
    return SCSI_OK;
}

WASM_EXPORT INT32 scsi_build_read_capacity10_resp(BYTE *buf, DWORD cap,
                                                  DWORD last_lba, DWORD block_len) {
    if (buf == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_READ_CAP10_RESP_LEN) return SCSI_ERR_SIZE;
    write_be32(buf, last_lba);
    write_be32(buf + 4, block_len);
    return (INT32)SCSI_READ_CAP10_RESP_LEN;
}

WASM_EXPORT INT32 scsi_parse_read_capacity10_resp(const BYTE *buf, DWORD len,
                                                  DWORD *out_last_lba,
                                                  DWORD *out_block_len) {
    if (buf == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_READ_CAP10_RESP_LEN) return SCSI_ERR_SIZE;
    if (out_last_lba != NULL)  *out_last_lba = read_be32(buf);
    if (out_block_len != NULL) *out_block_len = read_be32(buf + 4);
    return SCSI_OK;
}

/* ---- READ(10) (0x28) / WRITE(10) (0x2A) ---- */

WASM_EXPORT INT32 scsi_build_rw10(BYTE *cdb, DWORD cap, BYTE opcode,
                                  BYTE flags, DWORD lba, BYTE group_num,
                                  WORD xfer_len, BYTE control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_CDB_LEN_10) return SCSI_ERR_SIZE;
    if (opcode != SCSI_OP_READ_10 && opcode != SCSI_OP_WRITE_10) {
        return SCSI_ERR_BAD_OPCODE;
    }
    scsi_zero(cdb, SCSI_CDB_LEN_10);
    cdb[0] = opcode;
    cdb[1] = flags;
    write_be32(cdb + 2, lba);
    cdb[6] = (BYTE)(group_num & 0x1Fu);
    write_be16(cdb + 7, xfer_len);
    cdb[9] = control;
    return (INT32)SCSI_CDB_LEN_10;
}

WASM_EXPORT INT32 scsi_parse_rw10(const BYTE *cdb, DWORD len,
                                  BYTE *out_opcode, BYTE *out_flags,
                                  DWORD *out_lba, BYTE *out_group_num,
                                  WORD *out_xfer_len, BYTE *out_control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_CDB_LEN_10) return SCSI_ERR_SIZE;
    if (cdb[0] != SCSI_OP_READ_10 && cdb[0] != SCSI_OP_WRITE_10) {
        return SCSI_ERR_BAD_OPCODE;
    }
    if (out_opcode != NULL)    *out_opcode = cdb[0];
    if (out_flags != NULL)     *out_flags = cdb[1];
    if (out_lba != NULL)       *out_lba = read_be32(cdb + 2);
    if (out_group_num != NULL) *out_group_num = (BYTE)(cdb[6] & 0x1Fu);
    if (out_xfer_len != NULL)  *out_xfer_len = read_be16(cdb + 7);
    if (out_control != NULL)   *out_control = cdb[9];
    return SCSI_OK;
}

WASM_EXPORT INT32 scsi_build_read10(BYTE *cdb, DWORD cap,
                                    DWORD lba, WORD xfer_len,
                                    BYTE flags, BYTE control) {
    return scsi_build_rw10(cdb, cap, SCSI_OP_READ_10, flags, lba, 0u, xfer_len, control);
}

WASM_EXPORT INT32 scsi_build_write10(BYTE *cdb, DWORD cap,
                                     DWORD lba, WORD xfer_len,
                                     BYTE flags, BYTE control) {
    return scsi_build_rw10(cdb, cap, SCSI_OP_WRITE_10, flags, lba, 0u, xfer_len, control);
}

/* ---- READ(16) (0x88) / WRITE(16) (0x8A) ---- */

WASM_EXPORT INT32 scsi_build_rw16(BYTE *cdb, DWORD cap, BYTE opcode,
                                  BYTE flags, QWORD lba, DWORD xfer_len,
                                  BYTE group_num, BYTE control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_CDB_LEN_16) return SCSI_ERR_SIZE;
    if (opcode != SCSI_OP_READ_16 && opcode != SCSI_OP_WRITE_16) {
        return SCSI_ERR_BAD_OPCODE;
    }
    scsi_zero(cdb, SCSI_CDB_LEN_16);
    cdb[0] = opcode;
    cdb[1] = flags;
    write_be64(cdb + 2, lba);
    write_be32(cdb + 10, xfer_len);
    cdb[14] = (BYTE)(group_num & 0x1Fu);
    cdb[15] = control;
    return (INT32)SCSI_CDB_LEN_16;
}

WASM_EXPORT INT32 scsi_parse_rw16(const BYTE *cdb, DWORD len,
                                  BYTE *out_opcode, BYTE *out_flags,
                                  QWORD *out_lba, DWORD *out_xfer_len,
                                  BYTE *out_group_num, BYTE *out_control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_CDB_LEN_16) return SCSI_ERR_SIZE;
    if (cdb[0] != SCSI_OP_READ_16 && cdb[0] != SCSI_OP_WRITE_16) {
        return SCSI_ERR_BAD_OPCODE;
    }
    if (out_opcode != NULL)    *out_opcode = cdb[0];
    if (out_flags != NULL)     *out_flags = cdb[1];
    if (out_lba != NULL)       *out_lba = read_be64(cdb + 2);
    if (out_xfer_len != NULL)  *out_xfer_len = read_be32(cdb + 10);
    if (out_group_num != NULL) *out_group_num = (BYTE)(cdb[14] & 0x1Fu);
    if (out_control != NULL)   *out_control = cdb[15];
    return SCSI_OK;
}

WASM_EXPORT INT32 scsi_build_read16(BYTE *cdb, DWORD cap,
                                    QWORD lba, DWORD xfer_len,
                                    BYTE flags, BYTE control) {
    return scsi_build_rw16(cdb, cap, SCSI_OP_READ_16, flags, lba, xfer_len, 0u, control);
}

WASM_EXPORT INT32 scsi_build_write16(BYTE *cdb, DWORD cap,
                                     QWORD lba, DWORD xfer_len,
                                     BYTE flags, BYTE control) {
    return scsi_build_rw16(cdb, cap, SCSI_OP_WRITE_16, flags, lba, xfer_len, 0u, control);
}

/* ---- READ CAPACITY(16) (0x9E / SA 0x10, 16 bytes) & 32-byte response ---- */

WASM_EXPORT INT32 scsi_build_read_capacity16(BYTE *cdb, DWORD cap,
                                             QWORD lba, DWORD alloc_len,
                                             BYTE pmi, BYTE control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_CDB_LEN_16) return SCSI_ERR_SIZE;
    scsi_zero(cdb, SCSI_CDB_LEN_16);
    cdb[0] = SCSI_OP_SERVICE_ACTION_IN_16;
    cdb[1] = SCSI_SA_READ_CAPACITY_16;
    write_be64(cdb + 2, lba);
    write_be32(cdb + 10, alloc_len);
    cdb[14] = (BYTE)(pmi & 0x01u);
    cdb[15] = control;
    return (INT32)SCSI_CDB_LEN_16;
}

WASM_EXPORT INT32 scsi_parse_read_capacity16(const BYTE *cdb, DWORD len,
                                             QWORD *out_lba, DWORD *out_alloc_len,
                                             BYTE *out_pmi, BYTE *out_control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_CDB_LEN_16) return SCSI_ERR_SIZE;
    if (cdb[0] != SCSI_OP_SERVICE_ACTION_IN_16) return SCSI_ERR_BAD_OPCODE;
    if ((cdb[1] & 0x1Fu) != SCSI_SA_READ_CAPACITY_16) return SCSI_ERR_BAD_SERVICE_ACTION;
    if (out_lba != NULL)       *out_lba = read_be64(cdb + 2);
    if (out_alloc_len != NULL) *out_alloc_len = read_be32(cdb + 10);
    if (out_pmi != NULL)       *out_pmi = (BYTE)(cdb[14] & 0x01u);
    if (out_control != NULL)   *out_control = cdb[15];
    return SCSI_OK;
}

WASM_EXPORT INT32 scsi_build_read_capacity16_resp(BYTE *buf, DWORD cap,
                                                  QWORD last_lba, DWORD block_len,
                                                  BYTE lbppbe, BYTE lbpme_lbprz,
                                                  WORD lowest_aligned) {
    WORD w14;
    if (buf == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_READ_CAP16_RESP_LEN) return SCSI_ERR_SIZE;
    scsi_zero(buf, SCSI_READ_CAP16_RESP_LEN);
    write_be64(buf, last_lba);
    write_be32(buf + 8, block_len);
    buf[13] = (BYTE)(lbppbe & 0x0Fu);
    w14 = (WORD)(((WORD)(lbpme_lbprz & 0x03u) << 14) | (lowest_aligned & 0x3FFFu));
    write_be16(buf + 14, w14);
    return (INT32)SCSI_READ_CAP16_RESP_LEN;
}

WASM_EXPORT INT32 scsi_parse_read_capacity16_resp(const BYTE *buf, DWORD len,
                                                  QWORD *out_last_lba,
                                                  DWORD *out_block_len,
                                                  BYTE *out_prot_flags,
                                                  BYTE *out_lbppbe,
                                                  BYTE *out_lbpme_lbprz,
                                                  WORD *out_lowest_aligned) {
    WORD w14;
    if (buf == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_READ_CAP16_RESP_LEN) return SCSI_ERR_SIZE;
    if (out_last_lba != NULL)       *out_last_lba = read_be64(buf);
    if (out_block_len != NULL)      *out_block_len = read_be32(buf + 8);
    if (out_prot_flags != NULL)     *out_prot_flags = (BYTE)(buf[12] & 0x0Fu);
    if (out_lbppbe != NULL)         *out_lbppbe = (BYTE)(buf[13] & 0x0Fu);
    w14 = read_be16(buf + 14);
    if (out_lbpme_lbprz != NULL)    *out_lbpme_lbprz = (BYTE)((w14 >> 14) & 0x03u);
    if (out_lowest_aligned != NULL) *out_lowest_aligned = (WORD)(w14 & 0x3FFFu);
    return SCSI_OK;
}

/* ---- SYNCHRONIZE CACHE(10) (0x35, 10 bytes) ---- */

WASM_EXPORT INT32 scsi_build_sync_cache10(BYTE *cdb, DWORD cap,
                                          BYTE immed, DWORD lba,
                                          WORD num_blocks, BYTE group_num,
                                          BYTE control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_CDB_LEN_10) return SCSI_ERR_SIZE;
    scsi_zero(cdb, SCSI_CDB_LEN_10);
    cdb[0] = SCSI_OP_SYNCHRONIZE_CACHE_10;
    cdb[1] = (BYTE)((immed & 0x01u) << 1);
    write_be32(cdb + 2, lba);
    cdb[6] = (BYTE)(group_num & 0x1Fu);
    write_be16(cdb + 7, num_blocks);
    cdb[9] = control;
    return (INT32)SCSI_CDB_LEN_10;
}

WASM_EXPORT INT32 scsi_parse_sync_cache10(const BYTE *cdb, DWORD len,
                                          BYTE *out_immed, DWORD *out_lba,
                                          WORD *out_num_blocks, BYTE *out_group_num,
                                          BYTE *out_control) {
    if (cdb == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_CDB_LEN_10) return SCSI_ERR_SIZE;
    if (cdb[0] != SCSI_OP_SYNCHRONIZE_CACHE_10) return SCSI_ERR_BAD_OPCODE;
    if (out_immed != NULL)      *out_immed = (BYTE)((cdb[1] >> 1) & 0x01u);
    if (out_lba != NULL)        *out_lba = read_be32(cdb + 2);
    if (out_group_num != NULL)  *out_group_num = (BYTE)(cdb[6] & 0x1Fu);
    if (out_num_blocks != NULL) *out_num_blocks = read_be16(cdb + 7);
    if (out_control != NULL)    *out_control = cdb[9];
    return SCSI_OK;
}

/* ---- Fixed Sense Data (0x70 / 0x71, 18 bytes, SPC-4 Section 4.5.3) ---- */

WASM_EXPORT INT32 scsi_build_sense_fixed(BYTE *buf, DWORD cap,
                                         BYTE deferred, BYTE valid,
                                         BYTE flags_fm_eom_ili,
                                         BYTE sense_key, DWORD info,
                                         DWORD cmd_info,
                                         BYTE asc, BYTE ascq, BYTE fruc) {
    if (buf == NULL) return SCSI_ERR_NULL;
    if (cap < SCSI_SENSE_FIXED_LEN) return SCSI_ERR_SIZE;
    scsi_zero(buf, SCSI_SENSE_FIXED_LEN);
    buf[0] = (BYTE)((valid ? 0x80u : 0x00u) |
                    (deferred ? SCSI_SENSE_FIXED_DEFERRED : SCSI_SENSE_FIXED_CURRENT));
    buf[2] = (BYTE)((flags_fm_eom_ili & 0xE0u) | (sense_key & 0x0Fu));
    write_be32(buf + 3, info);
    buf[7] = (BYTE)(SCSI_SENSE_FIXED_LEN - 8u); /* 10 */
    write_be32(buf + 8, cmd_info);
    buf[12] = asc;
    buf[13] = ascq;
    buf[14] = fruc;
    return (INT32)SCSI_SENSE_FIXED_LEN;
}

WASM_EXPORT INT32 scsi_parse_sense_fixed(const BYTE *buf, DWORD len,
                                         BYTE *out_resp_code, BYTE *out_valid,
                                         BYTE *out_flags_fm_eom_ili,
                                         BYTE *out_sense_key, DWORD *out_info,
                                         DWORD *out_cmd_info,
                                         BYTE *out_asc, BYTE *out_ascq,
                                         BYTE *out_fruc) {
    BYTE rc;
    if (buf == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_SENSE_FIXED_LEN) return SCSI_ERR_SIZE;
    rc = (BYTE)(buf[0] & 0x7Fu);
    if (rc != SCSI_SENSE_FIXED_CURRENT && rc != SCSI_SENSE_FIXED_DEFERRED) {
        return SCSI_ERR_BAD_RESP_CODE;
    }
    if (out_resp_code != NULL)        *out_resp_code = rc;
    if (out_valid != NULL)            *out_valid = (BYTE)((buf[0] >> 7) & 0x01u);
    if (out_flags_fm_eom_ili != NULL) *out_flags_fm_eom_ili = (BYTE)(buf[2] & 0xE0u);
    if (out_sense_key != NULL)        *out_sense_key = (BYTE)(buf[2] & 0x0Fu);
    if (out_info != NULL)             *out_info = read_be32(buf + 3);
    if (out_cmd_info != NULL)         *out_cmd_info = read_be32(buf + 8);
    if (out_asc != NULL)              *out_asc = buf[12];
    if (out_ascq != NULL)             *out_ascq = buf[13];
    if (out_fruc != NULL)             *out_fruc = buf[14];
    return SCSI_OK;
}

/* ---- Descriptor Sense Data (0x72 / 0x73, SPC-4 Section 4.5.2) ---- */

WASM_EXPORT INT32 scsi_build_sense_descriptor(BYTE *buf, DWORD cap,
                                              BYTE deferred, BYTE sense_key,
                                              BYTE asc, BYTE ascq,
                                              BYTE has_info, QWORD info,
                                              BYTE has_cmd_info, QWORD cmd_info) {
    DWORD needed = SCSI_SENSE_DESC_HDR_LEN;
    DWORD pos = SCSI_SENSE_DESC_HDR_LEN;
    if (buf == NULL) return SCSI_ERR_NULL;
    if (has_info) needed += SCSI_SENSE_DESC_INFO_LEN;
    if (has_cmd_info) needed += SCSI_SENSE_DESC_CMDINFO_LEN;
    if (cap < needed) return SCSI_ERR_SIZE;
    scsi_zero(buf, needed);
    buf[0] = deferred ? SCSI_SENSE_DESC_DEFERRED : SCSI_SENSE_DESC_CURRENT;
    buf[1] = (BYTE)(sense_key & 0x0Fu);
    buf[2] = asc;
    buf[3] = ascq;
    buf[7] = (BYTE)(needed - SCSI_SENSE_DESC_HDR_LEN);

    if (has_info) {
        buf[pos + 0] = SCSI_SENSE_DESC_TYPE_INFO;
        buf[pos + 1] = 0x0Au; /* Additional length = 10 */
        buf[pos + 2] = 0x80u; /* VALID = 1 */
        write_be64(buf + pos + 4, info);
        pos += SCSI_SENSE_DESC_INFO_LEN;
    }
    if (has_cmd_info) {
        buf[pos + 0] = SCSI_SENSE_DESC_TYPE_CMDINFO;
        buf[pos + 1] = 0x0Au; /* Additional length = 10 */
        write_be64(buf + pos + 4, cmd_info);
        pos += SCSI_SENSE_DESC_CMDINFO_LEN;
    }
    return (INT32)pos;
}

WASM_EXPORT INT32 scsi_parse_sense_descriptor(const BYTE *buf, DWORD len,
                                              BYTE *out_resp_code, BYTE *out_sense_key,
                                              BYTE *out_asc, BYTE *out_ascq,
                                              BYTE *out_has_info, QWORD *out_info,
                                              BYTE *out_has_cmd_info, QWORD *out_cmd_info) {
    BYTE rc;
    DWORD add_len;
    DWORD end;
    DWORD pos;
    if (buf == NULL) return SCSI_ERR_NULL;
    if (len < SCSI_SENSE_DESC_HDR_LEN) return SCSI_ERR_SIZE;
    rc = (BYTE)(buf[0] & 0x7Fu);
    if (rc != SCSI_SENSE_DESC_CURRENT && rc != SCSI_SENSE_DESC_DEFERRED) {
        return SCSI_ERR_BAD_RESP_CODE;
    }
    if (out_resp_code != NULL)    *out_resp_code = rc;
    if (out_sense_key != NULL)    *out_sense_key = (BYTE)(buf[1] & 0x0Fu);
    if (out_asc != NULL)          *out_asc = buf[2];
    if (out_ascq != NULL)         *out_ascq = buf[3];
    if (out_has_info != NULL)     *out_has_info = 0u;
    if (out_info != NULL)         *out_info = 0u;
    if (out_has_cmd_info != NULL) *out_has_cmd_info = 0u;
    if (out_cmd_info != NULL)     *out_cmd_info = 0u;

    add_len = (DWORD)buf[7];
    end = SCSI_SENSE_DESC_HDR_LEN + add_len;
    if (end > len) {
        end = len;
    }
    pos = SCSI_SENSE_DESC_HDR_LEN;
    while (pos + 2u <= end) {
        BYTE dtype = buf[pos];
        DWORD dlen = (DWORD)buf[pos + 1];
        DWORD next = pos + 2u + dlen;
        if (next > end) {
            break;
        }
        if (dtype == SCSI_SENSE_DESC_TYPE_INFO && dlen == 0x0Au) {
            if (out_has_info != NULL) *out_has_info = 1u;
            if (out_info != NULL) *out_info = read_be64(buf + pos + 4);
        } else if (dtype == SCSI_SENSE_DESC_TYPE_CMDINFO && dlen == 0x0Au) {
            if (out_has_cmd_info != NULL) *out_has_cmd_info = 1u;
            if (out_cmd_info != NULL) *out_cmd_info = read_be64(buf + pos + 4);
        }
        pos = next;
    }
    return SCSI_OK;
}

/* ---- Lookup tables: Sense Key, Opcode, ASC+ASCQ, Device Type, Status ---- */

WASM_EXPORT const BYTE *scsi_sense_key_name(BYTE key) {
    static const char *const k_names[16] = {
        "NO SENSE",         /* 0x0 */
        "RECOVERED ERROR",  /* 0x1 */
        "NOT READY",        /* 0x2 */
        "MEDIUM ERROR",     /* 0x3 */
        "HARDWARE ERROR",   /* 0x4 */
        "ILLEGAL REQUEST",  /* 0x5 */
        "UNIT ATTENTION",   /* 0x6 */
        "DATA PROTECT",     /* 0x7 */
        "BLANK CHECK",      /* 0x8 */
        "VENDOR SPECIFIC",  /* 0x9 */
        "COPY ABORTED",     /* 0xA */
        "ABORTED COMMAND",  /* 0xB */
        "RESERVED (0x0C)",  /* 0xC */
        "VOLUME OVERFLOW",  /* 0xD */
        "MISCOMPARE",       /* 0xE */
        "COMPLETED"         /* 0xF */
    };
    return (const BYTE *)k_names[key & 0x0Fu];
}

WASM_EXPORT const BYTE *scsi_opcode_name(BYTE opcode) {
    switch (opcode) {
    case 0x00u: return (const BYTE *)"TEST UNIT READY";
    case 0x01u: return (const BYTE *)"REZERO UNIT";
    case 0x03u: return (const BYTE *)"REQUEST SENSE";
    case 0x04u: return (const BYTE *)"FORMAT UNIT";
    case 0x05u: return (const BYTE *)"READ BLOCK LIMITS";
    case 0x08u: return (const BYTE *)"READ(6)";
    case 0x0Au: return (const BYTE *)"WRITE(6)";
    case 0x0Bu: return (const BYTE *)"SEEK(6)";
    case 0x12u: return (const BYTE *)"INQUIRY";
    case 0x13u: return (const BYTE *)"VERIFY(6)";
    case 0x15u: return (const BYTE *)"MODE SELECT(6)";
    case 0x16u: return (const BYTE *)"RESERVE(6)";
    case 0x17u: return (const BYTE *)"RELEASE(6)";
    case 0x1Au: return (const BYTE *)"MODE SENSE(6)";
    case 0x1Bu: return (const BYTE *)"START STOP UNIT";
    case 0x1Cu: return (const BYTE *)"RECEIVE DIAGNOSTIC RESULTS";
    case 0x1Du: return (const BYTE *)"SEND DIAGNOSTIC";
    case 0x1Eu: return (const BYTE *)"PREVENT ALLOW MEDIUM REMOVAL";
    case 0x23u: return (const BYTE *)"READ FORMAT CAPACITIES";
    case 0x25u: return (const BYTE *)"READ CAPACITY(10)";
    case 0x28u: return (const BYTE *)"READ(10)";
    case 0x2Au: return (const BYTE *)"WRITE(10)";
    case 0x2Bu: return (const BYTE *)"SEEK(10)";
    case 0x2Eu: return (const BYTE *)"WRITE AND VERIFY(10)";
    case 0x2Fu: return (const BYTE *)"VERIFY(10)";
    case 0x35u: return (const BYTE *)"SYNCHRONIZE CACHE(10)";
    case 0x37u: return (const BYTE *)"READ DEFECT DATA(10)";
    case 0x3Bu: return (const BYTE *)"WRITE BUFFER";
    case 0x3Cu: return (const BYTE *)"READ BUFFER";
    case 0x3Eu: return (const BYTE *)"READ LONG(10)";
    case 0x3Fu: return (const BYTE *)"WRITE LONG(10)";
    case 0x42u: return (const BYTE *)"UNMAP";
    case 0x43u: return (const BYTE *)"READ TOC/PMA/ATIP";
    case 0x46u: return (const BYTE *)"GET CONFIGURATION";
    case 0x4Au: return (const BYTE *)"GET EVENT STATUS NOTIFICATION";
    case 0x51u: return (const BYTE *)"READ DISC INFORMATION";
    case 0x52u: return (const BYTE *)"READ TRACK INFORMATION";
    case 0x55u: return (const BYTE *)"MODE SELECT(10)";
    case 0x56u: return (const BYTE *)"RESERVE(10)";
    case 0x57u: return (const BYTE *)"RELEASE(10)";
    case 0x5Au: return (const BYTE *)"MODE SENSE(10)";
    case 0x5Bu: return (const BYTE *)"CLOSE TRACK/SESSION";
    case 0x5Cu: return (const BYTE *)"READ BUFFER CAPACITY";
    case 0x5Eu: return (const BYTE *)"PERSISTENT RESERVE IN";
    case 0x5Fu: return (const BYTE *)"PERSISTENT RESERVE OUT";
    case 0x7Fu: return (const BYTE *)"VARIABLE LENGTH CDB";
    case 0x88u: return (const BYTE *)"READ(16)";
    case 0x89u: return (const BYTE *)"COMPARE AND WRITE";
    case 0x8Au: return (const BYTE *)"WRITE(16)";
    case 0x8Eu: return (const BYTE *)"WRITE AND VERIFY(16)";
    case 0x8Fu: return (const BYTE *)"VERIFY(16)";
    case 0x91u: return (const BYTE *)"SYNCHRONIZE CACHE(16)";
    case 0x93u: return (const BYTE *)"WRITE SAME(16)";
    case 0x9Eu: return (const BYTE *)"SERVICE ACTION IN(16)";
    case 0x9Fu: return (const BYTE *)"SERVICE ACTION OUT(16)";
    case 0xA0u: return (const BYTE *)"REPORT LUNS";
    case 0xA2u: return (const BYTE *)"SECURITY PROTOCOL IN";
    case 0xA3u: return (const BYTE *)"MAINTENANCE IN";
    case 0xA4u: return (const BYTE *)"MAINTENANCE OUT";
    case 0xA8u: return (const BYTE *)"READ(12)";
    case 0xAAu: return (const BYTE *)"WRITE(12)";
    case 0xACu: return (const BYTE *)"GET PERFORMANCE";
    case 0xADu: return (const BYTE *)"READ DVD STRUCTURE";
    case 0xAFu: return (const BYTE *)"VERIFY(12)";
    case 0xB5u: return (const BYTE *)"SECURITY PROTOCOL OUT";
    case 0xBBu: return (const BYTE *)"SET CD SPEED";
    case 0xBEu: return (const BYTE *)"READ CD";
    default:    return (const BYTE *)"UNKNOWN OPCODE";
    }
}

WASM_EXPORT const BYTE *scsi_asc_name(BYTE asc, BYTE ascq) {
    WORD code = (WORD)(((WORD)asc << 8) | (WORD)ascq);
    switch (code) {
    case 0x0000u: return (const BYTE *)"NO ADDITIONAL SENSE INFORMATION";
    case 0x0006u: return (const BYTE *)"I/O PROCESS TERMINATED";
    case 0x0400u: return (const BYTE *)"LOGICAL UNIT NOT READY, CAUSE NOT REPORTABLE";
    case 0x0401u: return (const BYTE *)"LOGICAL UNIT IS IN PROCESS OF BECOMING READY";
    case 0x0402u: return (const BYTE *)"LOGICAL UNIT NOT READY, INITIALIZING COMMAND REQUIRED";
    case 0x0403u: return (const BYTE *)"LOGICAL UNIT NOT READY, MANUAL INTERVENTION REQUIRED";
    case 0x0404u: return (const BYTE *)"LOGICAL UNIT NOT READY, FORMAT IN PROGRESS";
    case 0x0409u: return (const BYTE *)"LOGICAL UNIT NOT READY, SELF-TEST IN PROGRESS";
    case 0x0B00u: return (const BYTE *)"WARNING";
    case 0x1100u: return (const BYTE *)"UNRECOVERED READ ERROR";
    case 0x1400u: return (const BYTE *)"RECORDED ENTITY NOT FOUND";
    case 0x1401u: return (const BYTE *)"RECORD NOT FOUND";
    case 0x2000u: return (const BYTE *)"INVALID COMMAND OPERATION CODE";
    case 0x2100u: return (const BYTE *)"LOGICAL BLOCK ADDRESS OUT OF RANGE";
    case 0x2400u: return (const BYTE *)"INVALID FIELD IN CDB";
    case 0x2500u: return (const BYTE *)"LOGICAL UNIT NOT SUPPORTED";
    case 0x2600u: return (const BYTE *)"INVALID FIELD IN PARAMETER LIST";
    case 0x2700u: return (const BYTE *)"WRITE PROTECTED";
    case 0x2800u: return (const BYTE *)"NOT READY TO READY CHANGE, MEDIUM MAY HAVE CHANGED";
    case 0x2900u: return (const BYTE *)"POWER ON, RESET, OR BUS DEVICE RESET OCCURRED";
    case 0x2901u: return (const BYTE *)"POWER ON OCCURRED";
    case 0x2902u: return (const BYTE *)"SCSI BUS RESET OCCURRED";
    case 0x2903u: return (const BYTE *)"BUS DEVICE RESET FUNCTION OCCURRED";
    case 0x2904u: return (const BYTE *)"DEVICE INTERNAL RESET";
    case 0x2A00u: return (const BYTE *)"PARAMETERS CHANGED";
    case 0x2A01u: return (const BYTE *)"MODE PARAMETERS CHANGED";
    case 0x2C00u: return (const BYTE *)"COMMAND SEQUENCE ERROR";
    case 0x3000u: return (const BYTE *)"INCOMPATIBLE MEDIUM INSTALLED";
    case 0x3001u: return (const BYTE *)"CANNOT READ MEDIUM - UNKNOWN FORMAT";
    case 0x3002u: return (const BYTE *)"CANNOT READ MEDIUM - INCOMPATIBLE FORMAT";
    case 0x3005u: return (const BYTE *)"CANNOT WRITE MEDIUM - INCOMPATIBLE FORMAT";
    case 0x3100u: return (const BYTE *)"MEDIUM FORMAT CORRUPTED";
    case 0x3A00u: return (const BYTE *)"MEDIUM NOT PRESENT";
    case 0x3A01u: return (const BYTE *)"MEDIUM NOT PRESENT - TRAY CLOSED";
    case 0x3A02u: return (const BYTE *)"MEDIUM NOT PRESENT - TRAY OPEN";
    case 0x3D00u: return (const BYTE *)"INVALID BITS IN IDENTIFY MESSAGE";
    case 0x3E01u: return (const BYTE *)"LOGICAL UNIT FAILURE";
    case 0x3F03u: return (const BYTE *)"INQUIRY DATA HAS CHANGED";
    case 0x3F0Eu: return (const BYTE *)"REPORTED LUNS DATA HAS CHANGED";
    case 0x4400u: return (const BYTE *)"INTERNAL TARGET FAILURE";
    case 0x4E00u: return (const BYTE *)"OVERLAPPED COMMANDS ATTEMPTED";
    case 0x5300u: return (const BYTE *)"MEDIA LOAD OR EJECT FAILED";
    case 0x5302u: return (const BYTE *)"MEDIUM REMOVAL PREVENTED";
    case 0x5A01u: return (const BYTE *)"OPERATOR MEDIUM REMOVAL REQUEST";
    case 0x6400u: return (const BYTE *)"ILLEGAL MODE FOR THIS TRACK";
    default:      return (const BYTE *)"UNKNOWN ASC/ASCQ";
    }
}

WASM_EXPORT const BYTE *scsi_device_type_name(BYTE pdt) {
    switch (pdt & 0x1Fu) {
    case 0x00u: return (const BYTE *)"DIRECT-ACCESS BLOCK DEVICE";
    case 0x01u: return (const BYTE *)"SEQUENTIAL-ACCESS DEVICE";
    case 0x02u: return (const BYTE *)"PRINTER DEVICE";
    case 0x03u: return (const BYTE *)"PROCESSOR DEVICE";
    case 0x04u: return (const BYTE *)"WRITE-ONCE DEVICE";
    case 0x05u: return (const BYTE *)"CD/DVD DEVICE";
    case 0x06u: return (const BYTE *)"SCANNER DEVICE";
    case 0x07u: return (const BYTE *)"OPTICAL MEMORY DEVICE";
    case 0x08u: return (const BYTE *)"MEDIUM CHANGER DEVICE";
    case 0x09u: return (const BYTE *)"COMMUNICATIONS DEVICE";
    case 0x0Cu: return (const BYTE *)"STORAGE ARRAY CONTROLLER";
    case 0x0Du: return (const BYTE *)"ENCLOSURE SERVICES DEVICE";
    case 0x0Eu: return (const BYTE *)"SIMPLIFIED DIRECT-ACCESS";
    case 0x0Fu: return (const BYTE *)"OPTICAL CARD READER/WRITER";
    case 0x10u: return (const BYTE *)"BRIDGE CONTROLLER";
    case 0x11u: return (const BYTE *)"OBJECT-BASED STORAGE";
    case 0x12u: return (const BYTE *)"AUTOMATION/DRIVE INTERFACE";
    case 0x1Eu: return (const BYTE *)"WELL KNOWN LOGICAL UNIT";
    case 0x1Fu: return (const BYTE *)"UNKNOWN OR NO DEVICE TYPE";
    default:    return (const BYTE *)"RESERVED DEVICE TYPE";
    }
}

WASM_EXPORT const BYTE *scsi_status_name(BYTE status) {
    switch (status) {
    case 0x00u: return (const BYTE *)"GOOD";
    case 0x02u: return (const BYTE *)"CHECK CONDITION";
    case 0x04u: return (const BYTE *)"CONDITION MET";
    case 0x08u: return (const BYTE *)"BUSY";
    case 0x18u: return (const BYTE *)"RESERVATION CONFLICT";
    case 0x28u: return (const BYTE *)"TASK SET FULL";
    case 0x30u: return (const BYTE *)"ACA ACTIVE";
    case 0x40u: return (const BYTE *)"TASK ABORTED";
    default:    return (const BYTE *)"UNKNOWN STATUS";
    }
}
