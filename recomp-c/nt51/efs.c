/*
 * Standalone freestanding C -> WASM port of NT 5.1 EFS kernel driver
 * (efs.sys) metadata, FSCTL, cipher, and stream header validators.
 *
 * Real NT 5.1 source references:
 *   base/fs/efs/efs.h
 *   base/fs/efs/efsrtl.h
 *   base/fs/efs/efs.c
 *   base/fs/efs/control.c
 *   base/fs/efs/efsrtl.c
 *   base/fs/efs/efsrtlsp.c
 *   public/internal/drivers/inc/efsstruc.h
 *
 * Pure freestanding C: no libc, no imports, no 64-bit multiplies,
 * static buffers only, uint8_t/uint32_t ABI for exported functions.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* -------------------------------------------------------------------------
 * Constants from base/fs/efs/efs.h
 * ------------------------------------------------------------------------- */
#define ALG_CLASS_DATA_ENCRYPT  (3u << 13)
#define ALG_TYPE_BLOCK          (3u << 9)
#define ALG_SID_DES             1u
#define ALG_SID_3DES            3u
#define ALG_SID_DESX            4u
#define ALG_SID_AES_256         16u
#define ALG_SID_AES             17u

#define CALG_DES                (ALG_CLASS_DATA_ENCRYPT | ALG_TYPE_BLOCK | ALG_SID_DES)
#define CALG_DESX               (ALG_CLASS_DATA_ENCRYPT | ALG_TYPE_BLOCK | ALG_SID_DESX)
#define CALG_3DES               (ALG_CLASS_DATA_ENCRYPT | ALG_TYPE_BLOCK | ALG_SID_3DES)
#define CALG_AES_256            (ALG_CLASS_DATA_ENCRYPT | ALG_TYPE_BLOCK | ALG_SID_AES_256)
#define CALG_AES                (ALG_CLASS_DATA_ENCRYPT | ALG_TYPE_BLOCK | ALG_SID_AES)

#define EFSFILTER_DEVICE_TYPE   0x1309u
#define EFS_NTC_DATA_HEADER     0x0E04u

#define EFS_EVENTDEPTH          3u
#define EFS_CONTEXTDEPTH        5u
#define EFS_KEYDEPTH            30u
#define EFS_ALGDEPTH            3u

#define EFS_DEFAULT_CACHE_SEC   5u
#define EFS_MIN_CACHE_PERIOD    2u
#define EFS_MAX_CACHE_PERIOD    30u
#define EFS_CACHEDEPTH          5u

#define EFS_STREAM_NORMAL       0u
#define EFS_STREAM_TRANSITION   1u
#define EFS_STRNAME_LENGTH      6u
#define EFS_FSCTL_HEADER_LENGTH 12u /* 3 * sizeof(ULONG) */

/* Approximate 32-bit DES/DESX/3DES/AES table sizes for blob sizing */
#define EFS_DES_KEYSIZE         8u
#define EFS_DES_BLOCKLEN        8u
#define EFS_DESX_KEYSIZE        24u
#define EFS_DES3_KEYSIZE        24u
#define EFS_AES_KEYSIZE_256     32u

#define EFS_DES_TABLESIZE       128u
#define EFS_DESX_TABLESIZE      144u
#define EFS_DES3_TABLESIZE      384u
#define EFS_AES_TABLESIZE_256   480u
/* 2 * sizeof(ULONG) + sizeof(PNPAGED_LOOKASIDE_LIST) on 32-bit x86 = 12 */
#define EFS_KEY_BLOB_HDR_SIZE   12u

#define EFS_DES_KEY_BLOB_LEN     (EFS_KEY_BLOB_HDR_SIZE + EFS_DES_TABLESIZE)
#define EFS_DESX_KEY_BLOB_LEN    (EFS_KEY_BLOB_HDR_SIZE + EFS_DESX_TABLESIZE)
#define EFS_DES3_KEY_BLOB_LEN    (EFS_KEY_BLOB_HDR_SIZE + EFS_DES3_TABLESIZE)
#define EFS_AES_KEY_BLOB_LEN_256 (EFS_KEY_BLOB_HDR_SIZE + EFS_AES_TABLESIZE_256)

/* -------------------------------------------------------------------------
 * Constants from base/fs/efs/efsrtl.h
 * ------------------------------------------------------------------------- */
#define EFS_IV_LO               0x9891AD13u
#define EFS_IV_HI               0x16911962u
#define EFS_AES_IVL_LO          0xE9161312u
#define EFS_AES_IVL_HI          0x5816657Bu
#define EFS_AES_IVH_LO          0x44918961u
#define EFS_AES_IVH_HI          0x1989ADBEu

#define EFS_CHUNK_SIZE          512u
#define EFS_MAX_LENGTH          (256u * 1024u)

#define NO_FURTHER_PROCESSING   0x00000000u
#define NEW_FILE_EFS_REQUIRED   0x00000001u
#define NEW_DIR_EFS_REQUIRED    0x00000002u
#define VERIFY_USER_REQUIRED    0x00000004u
#define TURN_ON_BIT_ONLY        0x00000008u
#define NO_OPEN_CACHE_CHECK     0x40000000u
#define TURN_ON_ENCRYPTION_BIT  0x80000000u
#define ACTION_REQUIRED         0x0FFFFFFFu

#define SYSTEM_IS_READONLY      0x00000001u

#define CREATE_EFS_FAIL         0x00000100u
#define OPEN_EFS_FAIL           0x00000200u
#define WRITE_EFS_FAIL          0x00000400u
#define OUT_OF_MEMORY           0x00000800u
#define EFS_FORMAT_ERROR        0x00001000u
#define NTOFS_EXCEPTION         0x00002000u
#define EFS_READ_SUCCESSFUL     0x00010000u

#define EFS_ERROR_MASK          (CREATE_EFS_FAIL | OPEN_EFS_FAIL | WRITE_EFS_FAIL | \
                                 OUT_OF_MEMORY | EFS_FORMAT_ERROR | NTOFS_EXCEPTION)

#define STRING_NEW_OR_EXIST_MASK 0x000F0000u
#define FILE_DIR_TYPE           0x0000000Fu
#define FILE_NEW                0x00000001u
#define FILE_EXISTING           0x00000002u
#define DIRECTORY_NEW           0x00000004u
#define DIRECTORY_EXISTING      0x00000008u
#define STREAM_NEW              0x00010000u
#define STREAM_EXISTING         0x00020000u

#define FILE_ENCRYPTED          0x00000002u
#define STREAM_ENCRYPTED        0x00000001u

/* -------------------------------------------------------------------------
 * Constants from public/internal/drivers/inc/efsstruc.h
 * ------------------------------------------------------------------------- */
#define EFS_VERSION_1           1u
#define EFS_VERSION_2           2u
#define EFS_CURRENT_VERSION     EFS_VERSION_2

#define MD5_HASH_SIZE           16u
#define SESSION_KEY_SIZE        8u
#define COMMON_FSCTL_HEADER_SIZE (7u * 4u + 2u * SESSION_KEY_SIZE) /* 44 */

#define EFS_EXP_FORMAT_CURRENT_VERSION 0x0100u
#define EFS_SIGNATURE_LENGTH    4u
#define EFS_STREAM_ID           0x1910u

#define EFS_SET_ENCRYPT         0u
#define EFS_SET_ATTRIBUTE       1u
#define EFS_DEL_ATTRIBUTE       2u
#define EFS_GET_ATTRIBUTE       3u
#define EFS_OVERWRITE_ATTRIBUTE 4u
#define EFS_ENCRYPT_DONE        5u
#define EFS_DECRYPT_BEGIN       6u

#define WRITE_EFS_ATTRIBUTE     0x00000001u
#define SET_EFS_KEYBLOB         0x00000002u

#define EFS_FSCTL_ON_DIR        0x80000000u
#define EFS_ENCRYPT_FILE        0x00000001u
#define EFS_DECRYPT_FILE        0x00000002u
#define EFS_ENCRYPT_STREAM      0x00000003u
#define EFS_DECRYPT_STREAM      0x00000004u
#define EFS_DECRYPT_DIRFILE     0x80000002u
#define EFS_ENCRYPT_DIRSTR      0x80000003u
#define EFS_DECRYPT_DIRSTR      0x80000004u

#define EFS_OPEN_NORMAL         1u
#define EFS_OPEN_RESTORE        2u
#define EFS_OPEN_BACKUP         3u

/* PUBLIC_KEY_SOURCE_TAG from efsstruc.h */
#define EFS_TAG_CRYPTOAPI_CONTAINER 1u
#define EFS_TAG_CERTIFICATE         2u
#define EFS_TAG_THUMBPRINT          3u

#define EFS_RECOVERY_POLICY_MAJOR_1 1u
#define EFS_RECOVERY_POLICY_MINOR_0 0u
#define EFS_RECOVERY_POLICY_MINOR_1 1u

/* Structure byte sizes (32-bit packed/natural layout in efsstruc.h) */
#define EFS_DATA_STREAM_HEADER_SIZE 84u
#define EFS_KEY_HEADER_SIZE         16u
#define EFS_ENCRYPTED_KEY_HDR_SIZE  20u
#define EFS_ENCRYPTED_KEYS_HDR_SIZE 4u
#define EFS_PUBLIC_KEY_INFO_MIN     12u
#define EFS_PKI_CONTAINER_MIN       28u
#define EFS_PKI_CERT_MIN            20u
#define EFS_PKI_THUMBPRINT_MIN      20u
#define EFS_RECOVERY_POLICY_HDR_SIZE 8u

/* From base/fs/efs/control.c */
#define FSCTL_SET_COMPRESSION       0x0009C040u
#define STATUS_SUCCESS              0x00000000u
#define STATUS_INVALID_DEVICE_REQ   0xC0000010u

/* From base/fs/efs/efsrtlsp.c EfsVerifyGeneralFsData */
#define EFS_GENERAL_FS_DATA_MIN     (4u * EFS_DES_BLOCKLEN + 3u * 4u) /* 44 */

/* Validation result codes */
#define EFS_OK                  0u
#define EFS_ERR_BOUNDS          1u
#define EFS_ERR_LENGTH          2u
#define EFS_ERR_VERSION         3u
#define EFS_ERR_DDF_OFFSET      4u
#define EFS_ERR_DRF_OFFSET      5u
#define EFS_ERR_KEY_ALIGN       6u
#define EFS_ERR_ALGORITHM       7u
#define EFS_ERR_ENTROPY         8u
#define EFS_ERR_KEY_COUNT       9u
#define EFS_ERR_RING_ENTRY      10u
#define EFS_ERR_TAG             11u
#define EFS_ERR_FSCODE          12u
#define EFS_ERR_SUBCODE         13u

/* FSCTL classification flags */
#define EFS_FSC_VALID           0x01u
#define EFS_FSC_KEY_DATA        0x02u
#define EFS_FSC_GENERAL_DATA    0x04u
#define EFS_FSC_MODIFIES_STATE  0x08u
#define EFS_FSC_TOUCHES_ATTR    0x10u
#define EFS_FSC_READS_ATTR      0x20u

/* SET_ENCRYPT subcode classification flags */
#define EFS_SUB_ENCRYPT         0x01u
#define EFS_SUB_DECRYPT         0x02u
#define EFS_SUB_FILE            0x04u
#define EFS_SUB_STREAM          0x08u
#define EFS_SUB_ON_DIR          0x10u

/* Context status decode flags */
#define EFS_CTX_ACTION          0x01u
#define EFS_CTX_ERROR           0x02u
#define EFS_CTX_READ_OK         0x04u
#define EFS_CTX_TURN_ON_BIT     0x08u
#define EFS_CTX_NO_CACHE_CHECK  0x10u

/* Constant query IDs */
#define EFS_CONST_DEVICE_TYPE       0u
#define EFS_CONST_NTC_DATA_HEADER   1u
#define EFS_CONST_CURRENT_VERSION   2u
#define EFS_CONST_CHUNK_SIZE        3u
#define EFS_CONST_MAX_LENGTH        4u
#define EFS_CONST_MD5_HASH_SIZE     5u
#define EFS_CONST_SESSION_KEY_SIZE  6u
#define EFS_CONST_STREAM_ID         7u
#define EFS_CONST_EXP_VERSION       8u
#define EFS_CONST_FSCTL_HDR_LEN     9u
#define EFS_CONST_COMMON_FSCTL_SIZE 10u
#define EFS_CONST_HDR_SIZE          11u
#define EFS_CONST_CALG_DES          12u
#define EFS_CONST_CALG_DESX         13u
#define EFS_CONST_CALG_3DES         14u
#define EFS_CONST_CALG_AES_256      15u
#define EFS_CONST_CALG_AES          16u
#define EFS_CONST_FSCTL_SET_COMP    17u
#define EFS_CONST_STATUS_INV_REQ    18u

/* Stat indices */
#define EFS_STAT_HDR_VALID      0u
#define EFS_STAT_HDR_REJECT     1u
#define EFS_STAT_KEY_VALID      2u
#define EFS_STAT_RING_VALID     3u
#define EFS_STAT_RING_KEYS      4u
#define EFS_STAT_FSCTL_VALID    5u
#define EFS_STAT_ERRORS         6u
#define EFS_STAT_COUNT          7u

/* -------------------------------------------------------------------------
 * Static workspace (avoid wasm stack overflow and memcpy/memset emission)
 * ------------------------------------------------------------------------- */
#define EFS_BUF_SIZE 16384u
#define EFS_MAX_RING_KEYS 1024u

static uint8_t g_efs_buf[EFS_BUF_SIZE];
static uint32_t g_efs_stats[EFS_STAT_COUNT];

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t read_u16_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static uint32_t check_slice(uint32_t offset, uint32_t len) {
    if (offset > EFS_BUF_SIZE) {
        return 0u;
    }
    if (len > (EFS_BUF_SIZE - offset)) {
        return 0u;
    }
    return 1u;
}

/* -------------------------------------------------------------------------
 * Buffer & reset helpers
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t efs_get_buf_ptr(void) {
    return (uint32_t)&g_efs_buf[0];
}

WASM_EXPORT uint32_t efs_get_buf_size(void) {
    return EFS_BUF_SIZE;
}

WASM_EXPORT void efs_reset(void) {
    uint32_t i;
    zero_bytes(g_efs_buf, EFS_BUF_SIZE);
    for (i = 0u; i < EFS_STAT_COUNT; i++) {
        g_efs_stats[i] = 0u;
    }
}

WASM_EXPORT uint32_t efs_get_stat(uint32_t idx) {
    if (idx >= EFS_STAT_COUNT) {
        return 0u;
    }
    return g_efs_stats[idx];
}

/* -------------------------------------------------------------------------
 * Constant queries (efs.h, efsrtl.h, efsstruc.h, control.c)
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t efs_get_constant(uint32_t id) {
    switch (id) {
        case EFS_CONST_DEVICE_TYPE:       return EFSFILTER_DEVICE_TYPE;
        case EFS_CONST_NTC_DATA_HEADER:   return EFS_NTC_DATA_HEADER;
        case EFS_CONST_CURRENT_VERSION:   return EFS_CURRENT_VERSION;
        case EFS_CONST_CHUNK_SIZE:        return EFS_CHUNK_SIZE;
        case EFS_CONST_MAX_LENGTH:        return EFS_MAX_LENGTH;
        case EFS_CONST_MD5_HASH_SIZE:     return MD5_HASH_SIZE;
        case EFS_CONST_SESSION_KEY_SIZE:  return SESSION_KEY_SIZE;
        case EFS_CONST_STREAM_ID:         return EFS_STREAM_ID;
        case EFS_CONST_EXP_VERSION:       return EFS_EXP_FORMAT_CURRENT_VERSION;
        case EFS_CONST_FSCTL_HDR_LEN:     return EFS_FSCTL_HEADER_LENGTH;
        case EFS_CONST_COMMON_FSCTL_SIZE: return COMMON_FSCTL_HEADER_SIZE;
        case EFS_CONST_HDR_SIZE:          return EFS_DATA_STREAM_HEADER_SIZE;
        case EFS_CONST_CALG_DES:          return CALG_DES;
        case EFS_CONST_CALG_DESX:         return CALG_DESX;
        case EFS_CONST_CALG_3DES:         return CALG_3DES;
        case EFS_CONST_CALG_AES_256:      return CALG_AES_256;
        case EFS_CONST_CALG_AES:          return CALG_AES;
        case EFS_CONST_FSCTL_SET_COMP:    return FSCTL_SET_COMPRESSION;
        case EFS_CONST_STATUS_INV_REQ:    return STATUS_INVALID_DEVICE_REQ;
        default:                          return 0u;
    }
}

WASM_EXPORT uint32_t efs_get_iv_word(uint32_t which) {
    switch (which) {
        case 0u: return EFS_IV_LO;
        case 1u: return EFS_IV_HI;
        case 2u: return EFS_AES_IVL_LO;
        case 3u: return EFS_AES_IVL_HI;
        case 4u: return EFS_AES_IVH_LO;
        case 5u: return EFS_AES_IVH_HI;
        default: return 0u;
    }
}

/* -------------------------------------------------------------------------
 * Cipher algorithm ID checks & key blob sizing (efs.h, efs.c)
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t efs_is_valid_cipher_alg(uint32_t alg_id) {
    switch (alg_id) {
        case CALG_DES:
        case CALG_DESX:
        case CALG_3DES:
        case CALG_AES_256:
        case CALG_AES:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t efs_cipher_key_bytes(uint32_t alg_id) {
    switch (alg_id) {
        case CALG_DES:     return 8u;
        case CALG_DESX:    return 16u; /* EFS expands 128-bit FEK to 192-bit */
        case CALG_3DES:    return 24u;
        case CALG_AES_256: return 32u;
        case CALG_AES:     return 32u;
        default:           return 0u;
    }
}

WASM_EXPORT uint32_t efs_cipher_entropy_bits(uint32_t alg_id) {
    switch (alg_id) {
        case CALG_DES:     return 56u;
        case CALG_DESX:    return 128u;
        case CALG_3DES:    return 168u;
        case CALG_AES_256: return 256u;
        case CALG_AES:     return 256u;
        default:           return 0u;
    }
}

WASM_EXPORT uint32_t efs_cipher_block_size(uint32_t alg_id) {
    switch (alg_id) {
        case CALG_DES:
        case CALG_DESX:
        case CALG_3DES:
            return 8u;
        case CALG_AES_256:
        case CALG_AES:
            return 16u;
        default:
            return 0u;
    }
}

/* Matches SetKeyTable in base/fs/efs/efs.c: 3DES calls Fips3Des3Key */
WASM_EXPORT uint32_t efs_cipher_requires_fips(uint32_t alg_id) {
    return (alg_id == CALG_3DES) ? 1u : 0u;
}

/* Matches GetKeyBlobLength in base/fs/efs/efs.c */
WASM_EXPORT uint32_t efs_get_key_blob_length(uint32_t alg_id, uint32_t alloc_max_buffer) {
    if (alloc_max_buffer != 0u) {
        return EFS_AES_KEY_BLOB_LEN_256;
    }
    switch (alg_id) {
        case CALG_DESX:    return EFS_DESX_KEY_BLOB_LEN;
        case CALG_3DES:    return EFS_DES3_KEY_BLOB_LEN;
        case CALG_AES_256: return EFS_AES_KEY_BLOB_LEN_256;
        case CALG_DES:
        default:           return EFS_DES_KEY_BLOB_LEN;
    }
}

/* -------------------------------------------------------------------------
 * Compression denial policy from base/fs/efs/control.c (EFSFsControl)
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t efs_is_compression_denied(
    uint32_t fs_control_code,
    uint32_t compression_format,
    uint32_t has_efs_attr
) {
    if (fs_control_code == FSCTL_SET_COMPRESSION &&
        compression_format != 0u &&
        has_efs_attr != 0u) {
        return STATUS_INVALID_DEVICE_REQ;
    }
    return STATUS_SUCCESS;
}

/* -------------------------------------------------------------------------
 * FSCTL_ENCRYPTION_FSCTL_IO classifiers (efsstruc.h, efsrtl.c)
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t efs_classify_fs_code(uint32_t efs_fs_code) {
    switch (efs_fs_code) {
        case EFS_SET_ENCRYPT:
            return EFS_FSC_VALID | EFS_FSC_MODIFIES_STATE;
        case EFS_SET_ATTRIBUTE:
            return EFS_FSC_VALID | EFS_FSC_KEY_DATA | EFS_FSC_TOUCHES_ATTR;
        case EFS_DEL_ATTRIBUTE:
            return EFS_FSC_VALID | EFS_FSC_GENERAL_DATA | EFS_FSC_TOUCHES_ATTR;
        case EFS_GET_ATTRIBUTE:
            return EFS_FSC_VALID | EFS_FSC_GENERAL_DATA | EFS_FSC_READS_ATTR;
        case EFS_OVERWRITE_ATTRIBUTE:
            return EFS_FSC_VALID | EFS_FSC_KEY_DATA | EFS_FSC_GENERAL_DATA | EFS_FSC_TOUCHES_ATTR;
        case EFS_ENCRYPT_DONE:
            return EFS_FSC_VALID | EFS_FSC_GENERAL_DATA | EFS_FSC_MODIFIES_STATE;
        case EFS_DECRYPT_BEGIN:
            return EFS_FSC_VALID | EFS_FSC_GENERAL_DATA | EFS_FSC_MODIFIES_STATE;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t efs_classify_sub_code(uint32_t sub_code) {
    switch (sub_code) {
        case EFS_ENCRYPT_FILE:
            return EFS_SUB_ENCRYPT | EFS_SUB_FILE;
        case EFS_DECRYPT_FILE:
            return EFS_SUB_DECRYPT | EFS_SUB_FILE;
        case EFS_ENCRYPT_STREAM:
            return EFS_SUB_ENCRYPT | EFS_SUB_STREAM;
        case EFS_DECRYPT_STREAM:
            return EFS_SUB_DECRYPT | EFS_SUB_STREAM;
        case EFS_DECRYPT_DIRFILE:
            return EFS_SUB_DECRYPT | EFS_SUB_FILE | EFS_SUB_ON_DIR;
        case EFS_ENCRYPT_DIRSTR:
            return EFS_SUB_ENCRYPT | EFS_SUB_STREAM | EFS_SUB_ON_DIR;
        case EFS_DECRYPT_DIRSTR:
            return EFS_SUB_DECRYPT | EFS_SUB_STREAM | EFS_SUB_ON_DIR;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t efs_validate_fsctl_header(uint32_t offset, uint32_t len) {
    const uint8_t *p;
    uint32_t plain_sub;
    uint32_t fs_code;
    uint32_t fsc_flags;

    if (check_slice(offset, len) == 0u) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_BOUNDS;
    }
    if (len < EFS_FSCTL_HEADER_LENGTH) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_LENGTH;
    }

    p = &g_efs_buf[offset];
    plain_sub = read_u32_le(p + 0u);
    fs_code = read_u32_le(p + 4u);

    fsc_flags = efs_classify_fs_code(fs_code);
    if ((fsc_flags & EFS_FSC_VALID) == 0u) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_FSCODE;
    }

    if (fs_code == EFS_SET_ENCRYPT) {
        if (efs_classify_sub_code(plain_sub) == 0u) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_SUBCODE;
        }
    }

    /* Check EfsVerifyGeneralFsData minimum length (efsrtlsp.c) */
    if (fs_code == EFS_GET_ATTRIBUTE ||
        fs_code == EFS_DEL_ATTRIBUTE ||
        fs_code == EFS_ENCRYPT_DONE ||
        fs_code == EFS_DECRYPT_BEGIN) {
        if ((len - EFS_FSCTL_HEADER_LENGTH) < EFS_GENERAL_FS_DATA_MIN) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_LENGTH;
        }
    }

    g_efs_stats[EFS_STAT_FSCTL_VALID]++;
    return EFS_OK;
}

/* -------------------------------------------------------------------------
 * Open cache policy & state flag decoders (efs.h, efsrtl.h, efsstruc.h)
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t efs_clamp_cache_period(uint32_t seconds) {
    if (seconds >= EFS_MIN_CACHE_PERIOD && seconds <= EFS_MAX_CACHE_PERIOD) {
        return seconds;
    }
    return EFS_DEFAULT_CACHE_SEC;
}

WASM_EXPORT uint32_t efs_decode_context_status(uint32_t status) {
    uint32_t out = 0u;
    if ((status & ACTION_REQUIRED) != 0u) {
        out |= EFS_CTX_ACTION;
    }
    if ((status & EFS_ERROR_MASK) != 0u) {
        out |= EFS_CTX_ERROR;
    }
    if ((status & EFS_READ_SUCCESSFUL) != 0u) {
        out |= EFS_CTX_READ_OK;
    }
    if ((status & TURN_ON_ENCRYPTION_BIT) != 0u) {
        out |= EFS_CTX_TURN_ON_BIT;
    }
    if ((status & NO_OPEN_CACHE_CHECK) != 0u) {
        out |= EFS_CTX_NO_CACHE_CHECK;
    }
    return out;
}

WASM_EXPORT uint32_t efs_set_attr_mask_valid(uint32_t mask) {
    uint32_t allowed = WRITE_EFS_ATTRIBUTE | SET_EFS_KEYBLOB;
    if (mask == 0u || (mask & ~allowed) != 0u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t efs_is_valid_open_type(uint32_t open_type) {
    return (open_type == EFS_OPEN_NORMAL ||
            open_type == EFS_OPEN_RESTORE ||
            open_type == EFS_OPEN_BACKUP) ? 1u : 0u;
}

WASM_EXPORT uint32_t efs_decode_stream_flags(uint32_t flags) {
    uint32_t obj = flags & FILE_DIR_TYPE;
    uint32_t str = flags & STRING_NEW_OR_EXIST_MASK;
    uint32_t ok_obj = (obj == FILE_NEW || obj == FILE_EXISTING ||
                       obj == DIRECTORY_NEW || obj == DIRECTORY_EXISTING) ? 1u : 0u;
    uint32_t ok_str = (str == 0u || str == STREAM_NEW || str == STREAM_EXISTING) ? 1u : 0u;
    if (ok_obj == 0u || ok_str == 0u) {
        return 0u;
    }
    return obj | str;
}

/* -------------------------------------------------------------------------
 * $EFS metadata stream validators (public/internal/drivers/inc/efsstruc.h)
 * ------------------------------------------------------------------------- */
WASM_EXPORT uint32_t efs_validate_stream_header(uint32_t offset, uint32_t len) {
    const uint8_t *p;
    uint32_t hdr_len;
    uint32_t version;
    uint32_t ddf_off;
    uint32_t drf_off;

    if (check_slice(offset, len) == 0u) {
        g_efs_stats[EFS_STAT_HDR_REJECT]++;
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_BOUNDS;
    }
    if (len < EFS_DATA_STREAM_HEADER_SIZE) {
        g_efs_stats[EFS_STAT_HDR_REJECT]++;
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_LENGTH;
    }

    p = &g_efs_buf[offset];
    hdr_len = read_u32_le(p + 0u);
    version = read_u32_le(p + 8u);
    ddf_off = read_u32_le(p + 64u);
    drf_off = read_u32_le(p + 68u);

    if (hdr_len < EFS_DATA_STREAM_HEADER_SIZE || hdr_len > len || hdr_len > EFS_MAX_LENGTH) {
        g_efs_stats[EFS_STAT_HDR_REJECT]++;
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_LENGTH;
    }
    if (version != EFS_VERSION_1 && version != EFS_VERSION_2) {
        g_efs_stats[EFS_STAT_HDR_REJECT]++;
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_VERSION;
    }
    if (ddf_off != 0u) {
        if (ddf_off < EFS_DATA_STREAM_HEADER_SIZE ||
            ddf_off >= hdr_len ||
            (hdr_len - ddf_off) < EFS_ENCRYPTED_KEYS_HDR_SIZE) {
            g_efs_stats[EFS_STAT_HDR_REJECT]++;
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_DDF_OFFSET;
        }
    }
    if (drf_off != 0u) {
        if (drf_off < EFS_DATA_STREAM_HEADER_SIZE ||
            drf_off >= hdr_len ||
            (hdr_len - drf_off) < EFS_ENCRYPTED_KEYS_HDR_SIZE) {
            g_efs_stats[EFS_STAT_HDR_REJECT]++;
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_DRF_OFFSET;
        }
    }

    g_efs_stats[EFS_STAT_HDR_VALID]++;
    return EFS_OK;
}

WASM_EXPORT uint32_t efs_validate_key_header(uint32_t offset, uint32_t len) {
    const uint8_t *p;
    uint32_t key_len;
    uint32_t entropy;
    uint32_t alg_id;
    uint32_t total;

    if (check_slice(offset, len) == 0u) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_BOUNDS;
    }
    if (len < EFS_KEY_HEADER_SIZE) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_LENGTH;
    }

    p = &g_efs_buf[offset];
    key_len = read_u32_le(p + 0u);
    entropy = read_u32_le(p + 4u);
    alg_id = read_u32_le(p + 8u);

    if (key_len == 0u || key_len > (len - EFS_KEY_HEADER_SIZE)) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_LENGTH;
    }
    total = EFS_KEY_HEADER_SIZE + key_len;
    /* efsstruc.h: EFS_KEY including KeyData must be a multiple of 8 bytes */
    if ((total & 7u) != 0u) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_KEY_ALIGN;
    }
    if (efs_is_valid_cipher_alg(alg_id) == 0u) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_ALGORITHM;
    }
    if (entropy == 0u || entropy > (key_len << 3)) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_ENTROPY;
    }

    g_efs_stats[EFS_STAT_KEY_VALID]++;
    return EFS_OK;
}

WASM_EXPORT uint32_t efs_validate_key_ring(uint32_t offset, uint32_t len) {
    uint32_t key_count;
    uint32_t cur;
    uint32_t rem;
    uint32_t i;

    if (check_slice(offset, len) == 0u) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_BOUNDS;
    }
    if (len < EFS_ENCRYPTED_KEYS_HDR_SIZE) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_LENGTH;
    }

    key_count = read_u32_le(&g_efs_buf[offset]);
    if (key_count > EFS_MAX_RING_KEYS) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_KEY_COUNT;
    }

    cur = offset + EFS_ENCRYPTED_KEYS_HDR_SIZE;
    rem = len - EFS_ENCRYPTED_KEYS_HDR_SIZE;

    for (i = 0u; i < key_count; i++) {
        const uint8_t *ek;
        uint32_t ek_len;
        uint32_t pki_off;
        uint32_t fek_len;
        uint32_t fek_off;
        uint32_t salt_off;

        if (rem < EFS_ENCRYPTED_KEY_HDR_SIZE) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_RING_ENTRY;
        }
        ek = &g_efs_buf[cur];
        ek_len = read_u32_le(ek + 0u);
        pki_off = read_u32_le(ek + 4u);
        fek_len = read_u32_le(ek + 8u);
        fek_off = read_u32_le(ek + 12u);
        salt_off = read_u32_le(ek + 16u);

        if (ek_len < EFS_ENCRYPTED_KEY_HDR_SIZE || ek_len > rem) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_RING_ENTRY;
        }
        if (pki_off != 0u && (pki_off < EFS_ENCRYPTED_KEY_HDR_SIZE || pki_off >= ek_len)) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_RING_ENTRY;
        }
        if (fek_off != 0u) {
            if (fek_off < EFS_ENCRYPTED_KEY_HDR_SIZE ||
                fek_off > ek_len ||
                fek_len > (ek_len - fek_off)) {
                g_efs_stats[EFS_STAT_ERRORS]++;
                return EFS_ERR_RING_ENTRY;
            }
        }
        if (salt_off != 0u && (salt_off < EFS_ENCRYPTED_KEY_HDR_SIZE || salt_off >= ek_len)) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_RING_ENTRY;
        }

        cur += ek_len;
        rem -= ek_len;
    }

    g_efs_stats[EFS_STAT_RING_VALID]++;
    g_efs_stats[EFS_STAT_RING_KEYS] += key_count;
    return EFS_OK;
}

WASM_EXPORT uint32_t efs_validate_full_stream(uint32_t offset, uint32_t len) {
    uint32_t rc;
    const uint8_t *p;
    uint32_t hdr_len;
    uint32_t ddf_off;
    uint32_t drf_off;

    rc = efs_validate_stream_header(offset, len);
    if (rc != EFS_OK) {
        return rc;
    }

    p = &g_efs_buf[offset];
    hdr_len = read_u32_le(p + 0u);
    ddf_off = read_u32_le(p + 64u);
    drf_off = read_u32_le(p + 68u);

    if (ddf_off != 0u) {
        rc = efs_validate_key_ring(offset + ddf_off, hdr_len - ddf_off);
        if (rc != EFS_OK) {
            return rc;
        }
    }
    if (drf_off != 0u) {
        rc = efs_validate_key_ring(offset + drf_off, hdr_len - drf_off);
        if (rc != EFS_OK) {
            return rc;
        }
    }
    return EFS_OK;
}

WASM_EXPORT uint32_t efs_validate_public_key_info(uint32_t offset, uint32_t len) {
    const uint8_t *p;
    uint32_t pki_len;
    uint32_t tag;

    if (check_slice(offset, len) == 0u) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_BOUNDS;
    }
    if (len < EFS_PUBLIC_KEY_INFO_MIN) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_LENGTH;
    }

    p = &g_efs_buf[offset];
    pki_len = read_u32_le(p + 0u);
    tag = read_u32_le(p + 8u);

    if (pki_len < EFS_PUBLIC_KEY_INFO_MIN || pki_len > len) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_LENGTH;
    }

    if (tag == EFS_TAG_CRYPTOAPI_CONTAINER) {
        uint32_t blob_off;
        uint32_t blob_len;
        if (pki_len < EFS_PKI_CONTAINER_MIN) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_LENGTH;
        }
        blob_off = read_u32_le(p + 20u);
        blob_len = read_u32_le(p + 24u);
        if (blob_off != 0u && (blob_off > pki_len || blob_len > (pki_len - blob_off))) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_BOUNDS;
        }
    } else if (tag == EFS_TAG_CERTIFICATE) {
        uint32_t cert_len;
        uint32_t cert_off;
        if (pki_len < EFS_PKI_CERT_MIN) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_LENGTH;
        }
        cert_len = read_u32_le(p + 12u);
        cert_off = read_u32_le(p + 16u);
        if (cert_off != 0u && (cert_off > pki_len || cert_len > (pki_len - cert_off))) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_BOUNDS;
        }
    } else if (tag == EFS_TAG_THUMBPRINT) {
        uint32_t tp_len;
        uint32_t hash_off;
        if (pki_len < EFS_PKI_THUMBPRINT_MIN) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_LENGTH;
        }
        tp_len = read_u32_le(p + 12u);
        hash_off = read_u32_le(p + 16u);
        if (hash_off != 0u && (hash_off > pki_len || tp_len > (pki_len - hash_off))) {
            g_efs_stats[EFS_STAT_ERRORS]++;
            return EFS_ERR_BOUNDS;
        }
    } else {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_TAG;
    }

    return EFS_OK;
}

WASM_EXPORT uint32_t efs_validate_recovery_policy_header(uint32_t offset, uint32_t len) {
    const uint8_t *p;
    uint32_t major;
    uint32_t minor;

    if (check_slice(offset, len) == 0u) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_BOUNDS;
    }
    if (len < EFS_RECOVERY_POLICY_HDR_SIZE) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_LENGTH;
    }

    p = &g_efs_buf[offset];
    major = read_u16_le(p + 0u);
    minor = read_u16_le(p + 2u);

    if (major != EFS_RECOVERY_POLICY_MAJOR_1) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_VERSION;
    }
    if (minor != EFS_RECOVERY_POLICY_MINOR_0 && minor != EFS_RECOVERY_POLICY_MINOR_1) {
        g_efs_stats[EFS_STAT_ERRORS]++;
        return EFS_ERR_VERSION;
    }
    return EFS_OK;
}

/* Deterministic FNV-1a 32-bit digest for verifying stream slices */
WASM_EXPORT uint32_t efs_digest_fnv1a(uint32_t offset, uint32_t len) {
    uint32_t hash = 2166136261u;
    uint32_t i;

    if (check_slice(offset, len) == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        hash ^= (uint32_t)g_efs_buf[offset + i];
        hash *= 16777619u;
    }
    return hash;
}
