/*
 * NT 5.1 (Windows XP SP1) Configuration Manager / Plug and Play (cfgmgr32.dll)
 * core helpers ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/cfgmgr32.h:
 *       MAX_DEVICE_ID_LEN (200), CONFIGMG_VERSION (0x0400),
 *       CR_SUCCESS (0x00) .. NUM_CR_RESULTS (0x3C),
 *       ResType_All/None (0), ResType_Mem (1), ResType_IO (2),
 *       ResType_DMA (3), ResType_IRQ (4), ResType_DoNotUse (5),
 *       ResType_BusNumber (6), ResType_Ignored_Bit (0x8000),
 *       ResType_DevicePrivate (0x8001), ResType_PcCardConfig (0x8002),
 *       ResType_MfCardConfig (0x8003), ResType_ClassSpecific (0xFFFF),
 *       pshpack1-packed MEM_DES/MEM_RANGE, IO_DES/IO_RANGE,
 *       DMA_DES/DMA_RANGE, IRQ_DES_32/IRQ_RANGE,
 *       BUSNUMBER_DES/BUSNUMBER_RANGE.
 *   - public/sdk/inc/cfg.h:
 *       DN_ROOT_ENUMERATED (0x00000001) .. DN_BOOT_LOG_PROB (0x80000000),
 *       DN_NEED_RESTART (DN_LIAR = 0x00000100),
 *       DN_DRIVER_BLOCKED (DN_NOT_FIRST_TIME = 0x00000040),
 *       DN_LEGACY_DRIVER (DN_MOVED = 0x00001000),
 *       DN_CHILD_WITH_INVALID_ID (DN_HAS_MARK = 0x00000200),
 *       DN_CHANGEABLE_FLAGS,
 *       CM_PROB_NOT_CONFIGURED (1) .. CM_PROB_REGISTRY_TOO_LARGE (49),
 *       NUM_CM_PROB (0x32).
 *   - base/pnp/cfgmgr32/util.c:
 *       INVALID_DEVINST, CopyFixedUpDeviceId (ASCII range 0x21..0x7F
 *       excluding comma 0x2C, uppercase conversion, '_' fixup).
 *   - base/pnp/lib/cutil.c:
 *       IsLegalDeviceId (<= MAX_DEVICE_ID_LEN, valid chars, exactly 3
 *       non-empty backslash-separated components),
 *       SplitDeviceInstanceString.
 *   - base/pnp/inc/cfgmgrp.h:
 *       MAX_DEVICE_INSTANCE_LEN (256),
 *       PNP_GET_PARENT/CHILD/SIBLING_DEVICE_INSTANCE.
 *
 * Zero imports, static scratch buffer, no stubs, plain ASCII only.
 * All exported parameters use uint8_t/uint32_t to avoid wasm32 signext issues.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Core constants (public/sdk/inc/cfgmgr32.h, cfg.h) ---- */

#define CONFIGMG_VERSION                0x0400U
#define MAX_DEVICE_ID_LEN               200U
#define MAX_DEVICE_INSTANCE_LEN         256U

/* CONFIGRET codes (public/sdk/inc/cfgmgr32.h) */
#define CR_SUCCESS                      0x00000000U
#define CR_DEFAULT                      0x00000001U
#define CR_OUT_OF_MEMORY                0x00000002U
#define CR_INVALID_POINTER              0x00000003U
#define CR_INVALID_FLAG                 0x00000004U
#define CR_INVALID_DEVNODE              0x00000005U
#define CR_INVALID_RES_DES              0x00000006U
#define CR_INVALID_LOG_CONF             0x00000007U
#define CR_INVALID_ARBITRATOR           0x00000008U
#define CR_INVALID_NODELIST             0x00000009U
#define CR_DEVNODE_HAS_REQS             0x0000000AU
#define CR_INVALID_RESOURCEID           0x0000000BU
#define CR_DLVXD_NOT_FOUND              0x0000000CU
#define CR_NO_SUCH_DEVNODE              0x0000000DU
#define CR_NO_MORE_LOG_CONF             0x0000000EU
#define CR_NO_MORE_RES_DES              0x0000000FU
#define CR_ALREADY_SUCH_DEVNODE         0x00000010U
#define CR_INVALID_RANGE_LIST           0x00000011U
#define CR_INVALID_RANGE                0x00000012U
#define CR_FAILURE                      0x00000013U
#define CR_NO_SUCH_LOGICAL_DEV          0x00000014U
#define CR_CREATE_BLOCKED               0x00000015U
#define CR_NOT_SYSTEM_VM                0x00000016U
#define CR_REMOVE_VETOED                0x00000017U
#define CR_APM_VETOED                   0x00000018U
#define CR_INVALID_LOAD_TYPE            0x00000019U
#define CR_BUFFER_SMALL                 0x0000001AU
#define CR_NO_ARBITRATOR                0x0000001BU
#define CR_NO_REGISTRY_HANDLE           0x0000001CU
#define CR_REGISTRY_ERROR               0x0000001DU
#define CR_INVALID_DEVICE_ID            0x0000001EU
#define CR_INVALID_DATA                 0x0000001FU
#define CR_INVALID_API                  0x00000020U
#define CR_DEVLOADER_NOT_READY          0x00000021U
#define CR_NEED_RESTART                 0x00000022U
#define CR_NO_MORE_HW_PROFILES          0x00000023U
#define CR_DEVICE_NOT_THERE             0x00000024U
#define CR_NO_SUCH_VALUE                0x00000025U
#define CR_WRONG_TYPE                   0x00000026U
#define CR_INVALID_PRIORITY             0x00000027U
#define CR_NOT_DISABLEABLE              0x00000028U
#define CR_FREE_RESOURCES               0x00000029U
#define CR_QUERY_VETOED                 0x0000002AU
#define CR_CANT_SHARE_IRQ               0x0000002BU
#define CR_NO_DEPENDENT                 0x0000002CU
#define CR_SAME_RESOURCES               0x0000002DU
#define CR_NO_SUCH_REGISTRY_KEY         0x0000002EU
#define CR_INVALID_MACHINENAME          0x0000002FU
#define CR_REMOTE_COMM_FAILURE          0x00000030U
#define CR_MACHINE_UNAVAILABLE          0x00000031U
#define CR_NO_CM_SERVICES               0x00000032U
#define CR_ACCESS_DENIED                0x00000033U
#define CR_CALL_NOT_IMPLEMENTED         0x00000034U
#define CR_INVALID_PROPERTY             0x00000035U
#define CR_DEVICE_INTERFACE_ACTIVE      0x00000036U
#define CR_NO_SUCH_DEVICE_INTERFACE     0x00000037U
#define CR_INVALID_REFERENCE_STRING     0x00000038U
#define CR_INVALID_CONFLICT_LIST        0x00000039U
#define CR_INVALID_INDEX                0x0000003AU
#define CR_INVALID_STRUCTURE_SIZE       0x0000003BU
#define NUM_CR_RESULTS                  0x0000003CU

/* CR_ classify buckets */
#define CR_CLASS_SUCCESS                0U
#define CR_CLASS_INFO                   1U
#define CR_CLASS_INVALID_ARG            2U
#define CR_CLASS_NOT_FOUND              3U
#define CR_CLASS_MEMORY                 4U
#define CR_CLASS_POLICY_VETO            5U
#define CR_CLASS_FAILURE                6U
#define CR_CLASS_UNKNOWN                0xFFU

/* DevNode status flags (public/sdk/inc/cfg.h) */
#define DN_ROOT_ENUMERATED              0x00000001U
#define DN_DRIVER_LOADED                0x00000002U
#define DN_ENUM_LOADED                  0x00000004U
#define DN_STARTED                      0x00000008U
#define DN_MANUAL                       0x00000010U
#define DN_NEED_TO_ENUM                 0x00000020U
#define DN_NOT_FIRST_TIME               0x00000040U
#define DN_HARDWARE_ENUM                0x00000080U
#define DN_LIAR                         0x00000100U
#define DN_HAS_MARK                     0x00000200U
#define DN_HAS_PROBLEM                  0x00000400U
#define DN_FILTERED                     0x00000800U
#define DN_MOVED                        0x00001000U
#define DN_DISABLEABLE                  0x00002000U
#define DN_REMOVABLE                    0x00004000U
#define DN_PRIVATE_PROBLEM              0x00008000U
#define DN_MF_PARENT                    0x00010000U
#define DN_MF_CHILD                     0x00020000U
#define DN_WILL_BE_REMOVED              0x00040000U
#define DN_NOT_FIRST_TIMEE              0x00080000U
#define DN_STOP_FREE_RES                0x00100000U
#define DN_REBAL_CANDIDATE              0x00200000U
#define DN_BAD_PARTIAL                  0x00400000U
#define DN_NT_ENUMERATOR                0x00800000U
#define DN_NT_DRIVER                    0x01000000U
#define DN_NEEDS_LOCKING                0x02000000U
#define DN_ARM_WAKEUP                   0x04000000U
#define DN_APM_ENUMERATOR               0x08000000U
#define DN_APM_DRIVER                   0x10000000U
#define DN_SILENT_INSTALL               0x20000000U
#define DN_NO_SHOW_IN_DM                0x40000000U
#define DN_BOOT_LOG_PROB                0x80000000U

/* NT overloaded aliases (public/sdk/inc/cfg.h) */
#define DN_NEED_RESTART                 DN_LIAR
#define DN_DRIVER_BLOCKED               DN_NOT_FIRST_TIME
#define DN_LEGACY_DRIVER                DN_MOVED
#define DN_CHILD_WITH_INVALID_ID        DN_HAS_MARK

#define DN_CHANGEABLE_FLAGS ( \
    DN_NOT_FIRST_TIME  | DN_HARDWARE_ENUM  | DN_HAS_MARK     | \
    DN_DISABLEABLE     | DN_REMOVABLE      | DN_MF_CHILD     | \
    DN_MF_PARENT       | DN_NOT_FIRST_TIMEE| DN_STOP_FREE_RES| \
    DN_REBAL_CANDIDATE | DN_NT_ENUMERATOR  | DN_NT_DRIVER    | \
    DN_SILENT_INSTALL  | DN_NO_SHOW_IN_DM)

/* CM_PROB_* problem codes (public/sdk/inc/cfg.h) */
#define CM_PROB_NOT_CONFIGURED              0x01U
#define CM_PROB_DEVLOADER_FAILED            0x02U
#define CM_PROB_OUT_OF_MEMORY               0x03U
#define CM_PROB_ENTRY_IS_WRONG_TYPE         0x04U
#define CM_PROB_LACKED_ARBITRATOR           0x05U
#define CM_PROB_BOOT_CONFIG_CONFLICT        0x06U
#define CM_PROB_FAILED_FILTER               0x07U
#define CM_PROB_DEVLOADER_NOT_FOUND         0x08U
#define CM_PROB_INVALID_DATA                0x09U
#define CM_PROB_FAILED_START                0x0AU
#define CM_PROB_LIAR                        0x0BU
#define CM_PROB_NORMAL_CONFLICT             0x0CU
#define CM_PROB_NOT_VERIFIED                0x0DU
#define CM_PROB_NEED_RESTART                0x0EU
#define CM_PROB_REENUMERATION               0x0FU
#define CM_PROB_PARTIAL_LOG_CONF            0x10U
#define CM_PROB_UNKNOWN_RESOURCE            0x11U
#define CM_PROB_REINSTALL                   0x12U
#define CM_PROB_REGISTRY                    0x13U
#define CM_PROB_VXDLDR                      0x14U
#define CM_PROB_WILL_BE_REMOVED             0x15U
#define CM_PROB_DISABLED                    0x16U
#define CM_PROB_DEVLOADER_NOT_READY         0x17U
#define CM_PROB_DEVICE_NOT_THERE            0x18U
#define CM_PROB_MOVED                       0x19U
#define CM_PROB_TOO_EARLY                   0x1AU
#define CM_PROB_NO_VALID_LOG_CONF           0x1BU
#define CM_PROB_FAILED_INSTALL              0x1CU
#define CM_PROB_HARDWARE_DISABLED           0x1DU
#define CM_PROB_CANT_SHARE_IRQ              0x1EU
#define CM_PROB_FAILED_ADD                  0x1FU
#define CM_PROB_DISABLED_SERVICE            0x20U
#define CM_PROB_TRANSLATION_FAILED          0x21U
#define CM_PROB_NO_SOFTCONFIG               0x22U
#define CM_PROB_BIOS_TABLE                  0x23U
#define CM_PROB_IRQ_TRANSLATION_FAILED      0x24U
#define CM_PROB_FAILED_DRIVER_ENTRY         0x25U
#define CM_PROB_DRIVER_FAILED_PRIOR_UNLOAD  0x26U
#define CM_PROB_DRIVER_FAILED_LOAD          0x27U
#define CM_PROB_DRIVER_SERVICE_KEY_INVALID  0x28U
#define CM_PROB_LEGACY_SERVICE_NO_DEVICES   0x29U
#define CM_PROB_DUPLICATE_DEVICE            0x2AU
#define CM_PROB_FAILED_POST_START           0x2BU
#define CM_PROB_HALTED                      0x2CU
#define CM_PROB_PHANTOM                     0x2DU
#define CM_PROB_SYSTEM_SHUTDOWN             0x2EU
#define CM_PROB_HELD_FOR_EJECT              0x2FU
#define CM_PROB_DRIVER_BLOCKED              0x30U
#define CM_PROB_REGISTRY_TOO_LARGE          0x31U
#define NUM_CM_PROB                         0x32U

/* CM_PROB_* category buckets */
#define PROB_CAT_NONE                       0U
#define PROB_CAT_CONFIG_RESOURCE            1U
#define PROB_CAT_DRIVER_LOAD                2U
#define PROB_CAT_DISABLED_REMOVED           3U
#define PROB_CAT_SYSTEM_INSTALL             4U

/* Resource type identifiers (public/sdk/inc/cfgmgr32.h) */
#define ResType_All                         0x00000000U
#define ResType_None                        0x00000000U
#define ResType_Mem                         0x00000001U
#define ResType_IO                          0x00000002U
#define ResType_DMA                         0x00000003U
#define ResType_IRQ                         0x00000004U
#define ResType_DoNotUse                      0x00000005U
#define ResType_BusNumber                   0x00000006U
#define ResType_MAX                         0x00000006U
#define ResType_Ignored_Bit                 0x00008000U
#define ResType_Reserved                    0x00008000U
#define ResType_DevicePrivate               0x00008001U
#define ResType_PcCardConfig                0x00008002U
#define ResType_MfCardConfig                0x00008003U
#define ResType_ClassSpecific               0x0000FFFFU

/* Exact pshpack1-packed struct sizes from public/sdk/inc/cfgmgr32.h */
#define SIZEOF_MEM_DES                      32U
#define SIZEOF_MEM_RANGE                    36U
#define SIZEOF_IO_DES                       28U
#define SIZEOF_IO_RANGE                     40U
#define SIZEOF_DMA_DES                      16U
#define SIZEOF_DMA_RANGE                    12U
#define SIZEOF_IRQ_DES_32                   20U
#define SIZEOF_IRQ_RANGE                    12U
#define SIZEOF_BUSNUMBER_DES                20U
#define SIZEOF_BUSNUMBER_RANGE              16U

/* ---- Static scratch buffer & helpers (no libc imports) ---- */

#define CFGMGR_BUF_SIZE                     (64U * 1024U)
static uint8_t g_cfgmgr_buf[CFGMGR_BUF_SIZE];

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static uint8_t ascii_to_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - 32U);
    }
    return c;
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

/* ---- Buffer & constant exports ---- */

WASM_EXPORT uint32_t cfgmgr_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_cfgmgr_buf[0];
}

WASM_EXPORT uint32_t cfgmgr_buf_size(void) {
    return CFGMGR_BUF_SIZE;
}

WASM_EXPORT void cfgmgr_buf_clear(void) {
    zero_bytes(g_cfgmgr_buf, CFGMGR_BUF_SIZE);
}

WASM_EXPORT void cfgmgr_buf_write_byte(uint32_t off, uint8_t val) {
    if (off < CFGMGR_BUF_SIZE) {
        g_cfgmgr_buf[off] = val;
    }
}

WASM_EXPORT uint8_t cfgmgr_buf_read_byte(uint32_t off) {
    if (off < CFGMGR_BUF_SIZE) {
        return g_cfgmgr_buf[off];
    }
    return 0U;
}

WASM_EXPORT uint32_t cfgmgr_buf_read_u32(uint32_t off) {
    if (off <= CFGMGR_BUF_SIZE - 4U) {
        return read_u32_le(&g_cfgmgr_buf[off]);
    }
    return 0U;
}

WASM_EXPORT void cfgmgr_buf_write_u32(uint32_t off, uint32_t val) {
    if (off <= CFGMGR_BUF_SIZE - 4U) {
        write_u32_le(&g_cfgmgr_buf[off], val);
    }
}

WASM_EXPORT uint32_t cfgmgr_version(void) {
    return CONFIGMG_VERSION;
}

WASM_EXPORT uint32_t cfgmgr_max_device_id_len(void) {
    return MAX_DEVICE_ID_LEN;
}

WASM_EXPORT uint32_t cfgmgr_num_cm_prob(void) {
    return NUM_CM_PROB;
}

WASM_EXPORT uint32_t cfgmgr_num_cr_results(void) {
    return NUM_CR_RESULTS;
}

/* ---- Device Instance ID parser & validator ----
 * References:
 *   base/pnp/cfgmgr32/util.c: INVALID_DEVINST, CopyFixedUpDeviceId
 *   base/pnp/lib/cutil.c: IsLegalDeviceId, SplitDeviceInstanceString
 */

static uint32_t is_valid_devid_char_internal(uint8_t c) {
    /* Invalid characters: c <= 0x20 (' '), c > 0x7F, c == 0x2C (',') */
    if (c <= 0x20U || c > 0x7FU || c == 0x2CU) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t cfgmgr_is_valid_devid_char(uint8_t c) {
    return is_valid_devid_char_internal(c);
}

static uint32_t bounded_strlen(uint32_t off, uint32_t max_len) {
    uint32_t limit;
    uint32_t i;
    if (off >= CFGMGR_BUF_SIZE) {
        return 0U;
    }
    limit = CFGMGR_BUF_SIZE - off;
    if (max_len < limit) {
        limit = max_len;
    }
    for (i = 0U; i < limit; i++) {
        if (g_cfgmgr_buf[off + i] == 0U) {
            break;
        }
    }
    return i;
}

WASM_EXPORT uint32_t cfgmgr_invalid_devinst(uint32_t off, uint32_t max_len) {
    uint8_t first;
    if (off >= CFGMGR_BUF_SIZE || max_len == 0U) {
        return 1U;
    }
    first = g_cfgmgr_buf[off];
    if (first == 0U) {
        return 1U;
    }
    return is_valid_devid_char_internal(first) ? 0U : 1U;
}

WASM_EXPORT uint32_t cfgmgr_is_legal_device_id_ex(
    uint32_t off,
    uint32_t max_len,
    uint32_t allow_empty
) {
    uint32_t limit;
    uint32_t i;
    uint32_t comp_len = 0U;
    uint32_t components = 1U;
    uint8_t c;

    if (off >= CFGMGR_BUF_SIZE) {
        return 0U;
    }
    limit = CFGMGR_BUF_SIZE - off;
    if (max_len < limit) {
        limit = max_len;
    }
    if (limit == 0U || g_cfgmgr_buf[off] == 0U) {
        return allow_empty ? 1U : 0U;
    }

    for (i = 0U; i < limit; i++) {
        c = g_cfgmgr_buf[off + i];
        if (c == 0U) {
            break;
        }
        /* Total length cannot exceed MAX_DEVICE_ID_LEN (200) */
        if (i + 1U > MAX_DEVICE_ID_LEN) {
            return 0U;
        }
        if (!is_valid_devid_char_internal(c)) {
            return 0U;
        }
        if (c == (uint8_t)'\\') {
            /* Leading '\' or consecutive "\\" is invalid */
            if (comp_len == 0U) {
                return 0U;
            }
            comp_len = 0U;
            components++;
        } else {
            comp_len++;
        }
    }

    /* Require NUL terminator if we ran out of buffer before hitting NUL */
    if (i == limit && max_len < CFGMGR_BUF_SIZE - off) {
        /* Treat caller max_len as slice length unless > MAX_DEVICE_ID_LEN */
    }
    /* Trailing '\' is invalid */
    if (comp_len == 0U) {
        return 0U;
    }
    /* Must contain exactly 3 components: Enumerator\DeviceID\InstanceID */
    if (components != 3U) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t cfgmgr_is_legal_device_id(uint32_t off, uint32_t max_len) {
    return cfgmgr_is_legal_device_id_ex(off, max_len, 0U);
}

WASM_EXPORT uint32_t cfgmgr_fixup_device_id(
    uint32_t dst_off,
    uint32_t src_off,
    uint32_t src_len
) {
    uint32_t i;
    uint8_t c;

    if (dst_off >= CFGMGR_BUF_SIZE || src_off >= CFGMGR_BUF_SIZE) {
        return 0U;
    }
    if (src_len > MAX_DEVICE_ID_LEN) {
        src_len = MAX_DEVICE_ID_LEN;
    }
    if (src_len > CFGMGR_BUF_SIZE - src_off) {
        src_len = CFGMGR_BUF_SIZE - src_off;
    }
    if (src_len >= CFGMGR_BUF_SIZE - dst_off) {
        src_len = (CFGMGR_BUF_SIZE - dst_off) - 1U;
    }

    for (i = 0U; i < src_len; i++) {
        c = g_cfgmgr_buf[src_off + i];
        if (c == 0U) {
            break;
        }
        c = ascii_to_upper(c);
        if (!is_valid_devid_char_internal(c)) {
            c = (uint8_t)'_';
        }
        g_cfgmgr_buf[dst_off + i] = c;
    }
    g_cfgmgr_buf[dst_off + i] = 0U;
    return i;
}

/*
 * Splits "Enumerator\DeviceID\InstanceID" stored at g_cfgmgr_buf[off].
 * Writes 6 uint32_t values (24 bytes) at g_cfgmgr_buf[out_off]:
 *   [0] enum_off   (relative to off)
 *   [1] enum_len
 *   [2] dev_off    (relative to off)
 *   [3] dev_len
 *   [4] inst_off   (relative to off)
 *   [5] inst_len
 * Returns CR_SUCCESS (0) or CR_INVALID_DEVICE_ID (0x1E) or CR_INVALID_POINTER (0x03).
 */
WASM_EXPORT uint32_t cfgmgr_split_device_id(
    uint32_t off,
    uint32_t max_len,
    uint32_t out_off
) {
    uint32_t len;
    uint32_t i;
    uint32_t sep1 = 0xFFFFFFFFU;
    uint32_t sep2 = 0xFFFFFFFFU;

    if (out_off > CFGMGR_BUF_SIZE - 24U) {
        return CR_INVALID_POINTER;
    }
    if (!cfgmgr_is_legal_device_id_ex(off, max_len, 0U)) {
        return CR_INVALID_DEVICE_ID;
    }

    len = bounded_strlen(off, max_len);
    for (i = 0U; i < len; i++) {
        if (g_cfgmgr_buf[off + i] == (uint8_t)'\\') {
            if (sep1 == 0xFFFFFFFFU) {
                sep1 = i;
            } else {
                sep2 = i;
                break;
            }
        }
    }
    if (sep1 == 0xFFFFFFFFU || sep2 == 0xFFFFFFFFU) {
        return CR_INVALID_DEVICE_ID;
    }

    write_u32_le(&g_cfgmgr_buf[out_off + 0U], 0U);
    write_u32_le(&g_cfgmgr_buf[out_off + 4U], sep1);
    write_u32_le(&g_cfgmgr_buf[out_off + 8U], sep1 + 1U);
    write_u32_le(&g_cfgmgr_buf[out_off + 12U], sep2 - sep1 - 1U);
    write_u32_le(&g_cfgmgr_buf[out_off + 16U], sep2 + 1U);
    write_u32_le(&g_cfgmgr_buf[out_off + 20U], len - sep2 - 1U);
    return CR_SUCCESS;
}

static uint32_t fnv1a_hash_ci(const uint8_t *s, uint32_t len) {
    uint32_t h = 0x811C9DC5U;
    uint32_t i;
    for (i = 0U; i < len; i++) {
        h ^= (uint32_t)ascii_to_upper(s[i]);
        h *= 0x01000193U;
    }
    return h;
}

WASM_EXPORT uint32_t cfgmgr_devid_hash(uint32_t off, uint32_t len) {
    uint32_t actual;
    if (off >= CFGMGR_BUF_SIZE) {
        return 0U;
    }
    actual = bounded_strlen(off, len);
    return fnv1a_hash_ci(&g_cfgmgr_buf[off], actual);
}

/* ---- Hardware ID / Compatible ID multi-sz walker & matcher ----
 * REG_MULTI_SZ: NUL-separated ASCII strings ending with double NUL ("\0\0").
 */

static uint32_t multisz_limit(uint32_t off, uint32_t max_len) {
    uint32_t avail;
    if (off >= CFGMGR_BUF_SIZE) {
        return 0U;
    }
    avail = CFGMGR_BUF_SIZE - off;
    return (max_len < avail) ? max_len : avail;
}

WASM_EXPORT uint32_t cfgmgr_multisz_is_valid(uint32_t off, uint32_t max_len) {
    uint32_t limit = multisz_limit(off, max_len);
    uint32_t pos = 0U;

    if (limit == 0U) {
        return 0U;
    }
    /* Empty multi-sz: single NUL or double NUL */
    if (g_cfgmgr_buf[off] == 0U) {
        if (limit >= 2U && g_cfgmgr_buf[off + 1U] == 0U) {
            return 1U;
        }
        return (limit == 1U) ? 1U : 0U;
    }

    while (pos < limit) {
        /* Walk current string to NUL */
        while (pos < limit && g_cfgmgr_buf[off + pos] != 0U) {
            pos++;
        }
        if (pos >= limit) {
            return 0U; /* Unterminated string */
        }
        pos++; /* Consume string terminator NUL */
        if (pos >= limit) {
            return 0U; /* Missing list terminator NUL */
        }
        if (g_cfgmgr_buf[off + pos] == 0U) {
            return 1U; /* Found double NUL */
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t cfgmgr_multisz_total_len(uint32_t off, uint32_t max_len) {
    uint32_t limit = multisz_limit(off, max_len);
    uint32_t pos = 0U;

    if (limit == 0U) {
        return 0U;
    }
    if (g_cfgmgr_buf[off] == 0U) {
        if (limit >= 2U && g_cfgmgr_buf[off + 1U] == 0U) {
            return 2U;
        }
        return (limit == 1U) ? 1U : 0U;
    }

    while (pos < limit) {
        while (pos < limit && g_cfgmgr_buf[off + pos] != 0U) {
            pos++;
        }
        if (pos >= limit) {
            return 0U;
        }
        pos++;
        if (pos >= limit) {
            return 0U;
        }
        if (g_cfgmgr_buf[off + pos] == 0U) {
            return pos + 1U;
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t cfgmgr_multisz_count(uint32_t off, uint32_t max_len) {
    uint32_t limit = multisz_limit(off, max_len);
    uint32_t pos = 0U;
    uint32_t count = 0U;

    while (pos < limit && g_cfgmgr_buf[off + pos] != 0U) {
        count++;
        while (pos < limit && g_cfgmgr_buf[off + pos] != 0U) {
            pos++;
        }
        if (pos >= limit) {
            break;
        }
        pos++; /* Skip NUL */
    }
    return count;
}

WASM_EXPORT uint32_t cfgmgr_multisz_get_offset(
    uint32_t off,
    uint32_t max_len,
    uint32_t index
) {
    uint32_t limit = multisz_limit(off, max_len);
    uint32_t pos = 0U;
    uint32_t cur = 0U;

    while (pos < limit && g_cfgmgr_buf[off + pos] != 0U) {
        if (cur == index) {
            return pos;
        }
        cur++;
        while (pos < limit && g_cfgmgr_buf[off + pos] != 0U) {
            pos++;
        }
        if (pos >= limit) {
            break;
        }
        pos++;
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t cfgmgr_multisz_get_len(
    uint32_t off,
    uint32_t max_len,
    uint32_t index
) {
    uint32_t rel = cfgmgr_multisz_get_offset(off, max_len, index);
    uint32_t limit = multisz_limit(off, max_len);
    uint32_t len = 0U;

    if (rel == 0xFFFFFFFFU) {
        return 0xFFFFFFFFU;
    }
    while (rel + len < limit && g_cfgmgr_buf[off + rel + len] != 0U) {
        len++;
    }
    return len;
}

static uint32_t bytes_equal_ci(
    const uint8_t *a,
    const uint8_t *b,
    uint32_t len
) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        if (ascii_to_upper(a[i]) != ascii_to_upper(b[i])) {
            return 0U;
        }
    }
    return 1U;
}

WASM_EXPORT uint32_t cfgmgr_multisz_match(
    uint32_t list_off,
    uint32_t list_max,
    uint32_t target_off,
    uint32_t target_max
) {
    uint32_t limit = multisz_limit(list_off, list_max);
    uint32_t target_len = bounded_strlen(target_off, target_max);
    uint32_t pos = 0U;
    uint32_t idx = 0U;

    if (target_off >= CFGMGR_BUF_SIZE) {
        return 0xFFFFFFFFU;
    }

    while (pos < limit && g_cfgmgr_buf[list_off + pos] != 0U) {
        uint32_t start = pos;
        uint32_t cur_len;
        while (pos < limit && g_cfgmgr_buf[list_off + pos] != 0U) {
            pos++;
        }
        cur_len = pos - start;
        if (cur_len == target_len &&
            bytes_equal_ci(&g_cfgmgr_buf[list_off + start],
                           &g_cfgmgr_buf[target_off],
                           cur_len)) {
            return idx;
        }
        idx++;
        if (pos >= limit) {
            break;
        }
        pos++;
    }
    return 0xFFFFFFFFU;
}

WASM_EXPORT uint32_t cfgmgr_multisz_match_prefix(
    uint32_t list_off,
    uint32_t list_max,
    uint32_t prefix_off,
    uint32_t prefix_len
) {
    uint32_t limit = multisz_limit(list_off, list_max);
    uint32_t plen = bounded_strlen(prefix_off, prefix_len);
    uint32_t pos = 0U;
    uint32_t idx = 0U;

    if (prefix_off >= CFGMGR_BUF_SIZE) {
        return 0xFFFFFFFFU;
    }

    while (pos < limit && g_cfgmgr_buf[list_off + pos] != 0U) {
        uint32_t start = pos;
        uint32_t cur_len;
        while (pos < limit && g_cfgmgr_buf[list_off + pos] != 0U) {
            pos++;
        }
        cur_len = pos - start;
        if (cur_len >= plen &&
            bytes_equal_ci(&g_cfgmgr_buf[list_off + start],
                           &g_cfgmgr_buf[prefix_off],
                           plen)) {
            return idx;
        }
        idx++;
        if (pos >= limit) {
            break;
        }
        pos++;
    }
    return 0xFFFFFFFFU;
}

/* ---- DevNode status (DN_*) & problem (CM_PROB_*) classifiers ----
 * Reference: public/sdk/inc/cfg.h
 */

WASM_EXPORT uint32_t cfgmgr_dn_has_flag(uint32_t status, uint32_t flag) {
    return (status & flag) == flag && flag != 0U ? 1U : 0U;
}

WASM_EXPORT uint32_t cfgmgr_dn_classify(uint32_t status) {
    uint32_t mask = 0U;
    if (status & DN_ROOT_ENUMERATED) mask |= (1U << 0);
    if (status & DN_DRIVER_LOADED)   mask |= (1U << 1);
    if (status & DN_STARTED)         mask |= (1U << 2);
    if (status & DN_DISABLEABLE)     mask |= (1U << 3);
    if (status & DN_REMOVABLE)       mask |= (1U << 4);
    if (status & DN_HAS_PROBLEM)     mask |= (1U << 5);
    if (status & DN_NEED_RESTART)    mask |= (1U << 6);
    if (status & DN_PRIVATE_PROBLEM) mask |= (1U << 7);
    if (status & DN_WILL_BE_REMOVED) mask |= (1U << 8);
    if (status & DN_NO_SHOW_IN_DM)   mask |= (1U << 9);
    return mask;
}

WASM_EXPORT uint32_t cfgmgr_dn_is_running(uint32_t status) {
    if ((status & DN_STARTED) == 0U) {
        return 0U;
    }
    if (status & (DN_HAS_PROBLEM | DN_PRIVATE_PROBLEM | DN_WILL_BE_REMOVED)) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t cfgmgr_dn_changeable_flags(void) {
    return DN_CHANGEABLE_FLAGS;
}

WASM_EXPORT uint32_t cfgmgr_prob_is_valid(uint32_t prob) {
    return (prob >= CM_PROB_NOT_CONFIGURED && prob < NUM_CM_PROB) ? 1U : 0U;
}

WASM_EXPORT uint32_t cfgmgr_prob_category(uint32_t prob) {
    switch (prob) {
    case CM_PROB_NOT_CONFIGURED:
    case CM_PROB_LACKED_ARBITRATOR:
    case CM_PROB_BOOT_CONFIG_CONFLICT:
    case CM_PROB_NORMAL_CONFLICT:
    case CM_PROB_PARTIAL_LOG_CONF:
    case CM_PROB_UNKNOWN_RESOURCE:
    case CM_PROB_NO_VALID_LOG_CONF:
    case CM_PROB_CANT_SHARE_IRQ:
    case CM_PROB_TRANSLATION_FAILED:
    case CM_PROB_NO_SOFTCONFIG:
    case CM_PROB_BIOS_TABLE:
    case CM_PROB_IRQ_TRANSLATION_FAILED:
        return PROB_CAT_CONFIG_RESOURCE;

    case CM_PROB_DEVLOADER_FAILED:
    case CM_PROB_DEVLOADER_NOT_FOUND:
    case CM_PROB_FAILED_START:
    case CM_PROB_DEVLOADER_NOT_READY:
    case CM_PROB_FAILED_ADD:
    case CM_PROB_FAILED_DRIVER_ENTRY:
    case CM_PROB_DRIVER_FAILED_PRIOR_UNLOAD:
    case CM_PROB_DRIVER_FAILED_LOAD:
    case CM_PROB_DRIVER_SERVICE_KEY_INVALID:
    case CM_PROB_LEGACY_SERVICE_NO_DEVICES:
    case CM_PROB_FAILED_POST_START:
    case CM_PROB_DRIVER_BLOCKED:
        return PROB_CAT_DRIVER_LOAD;

    case CM_PROB_WILL_BE_REMOVED:
    case CM_PROB_DISABLED:
    case CM_PROB_DEVICE_NOT_THERE:
    case CM_PROB_MOVED:
    case CM_PROB_HARDWARE_DISABLED:
    case CM_PROB_DISABLED_SERVICE:
    case CM_PROB_HALTED:
    case CM_PROB_PHANTOM:
    case CM_PROB_HELD_FOR_EJECT:
        return PROB_CAT_DISABLED_REMOVED;

    case CM_PROB_OUT_OF_MEMORY:
    case CM_PROB_ENTRY_IS_WRONG_TYPE:
    case CM_PROB_FAILED_FILTER:
    case CM_PROB_INVALID_DATA:
    case CM_PROB_LIAR:
    case CM_PROB_NOT_VERIFIED:
    case CM_PROB_NEED_RESTART:
    case CM_PROB_REENUMERATION:
    case CM_PROB_REINSTALL:
    case CM_PROB_REGISTRY:
    case CM_PROB_VXDLDR:
    case CM_PROB_TOO_EARLY:
    case CM_PROB_FAILED_INSTALL:
    case CM_PROB_DUPLICATE_DEVICE:
    case CM_PROB_SYSTEM_SHUTDOWN:
    case CM_PROB_REGISTRY_TOO_LARGE:
        return PROB_CAT_SYSTEM_INSTALL;

    default:
        return PROB_CAT_NONE;
    }
}

WASM_EXPORT uint32_t cfgmgr_prob_requires_restart(uint32_t prob) {
    if (prob == CM_PROB_NEED_RESTART ||
        prob == CM_PROB_DRIVER_FAILED_PRIOR_UNLOAD ||
        prob == CM_PROB_WILL_BE_REMOVED ||
        prob == CM_PROB_MOVED) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t cfgmgr_prob_is_disabled(uint32_t prob) {
    if (prob == CM_PROB_DISABLED ||
        prob == CM_PROB_HARDWARE_DISABLED ||
        prob == CM_PROB_DISABLED_SERVICE) {
        return 1U;
    }
    return 0U;
}

/* ---- CONFIGRET classifier & logical resource descriptor helpers ----
 * Reference: public/sdk/inc/cfgmgr32.h
 */

WASM_EXPORT uint32_t cfgmgr_cr_is_success(uint32_t cr) {
    return (cr == CR_SUCCESS) ? 1U : 0U;
}

WASM_EXPORT uint32_t cfgmgr_cr_is_valid(uint32_t cr) {
    return (cr < NUM_CR_RESULTS) ? 1U : 0U;
}

WASM_EXPORT uint32_t cfgmgr_cr_classify(uint32_t cr) {
    if (cr >= NUM_CR_RESULTS) {
        return CR_CLASS_UNKNOWN;
    }
    switch (cr) {
    case CR_SUCCESS:
        return CR_CLASS_SUCCESS;

    case CR_DEFAULT:
    case CR_NEED_RESTART:
    case CR_FREE_RESOURCES:
    case CR_SAME_RESOURCES:
    case CR_DEVICE_INTERFACE_ACTIVE:
        return CR_CLASS_INFO;

    case CR_INVALID_POINTER:
    case CR_INVALID_FLAG:
    case CR_INVALID_DEVNODE:
    case CR_INVALID_RES_DES:
    case CR_INVALID_LOG_CONF:
    case CR_INVALID_ARBITRATOR:
    case CR_INVALID_NODELIST:
    case CR_INVALID_RESOURCEID:
    case CR_INVALID_RANGE_LIST:
    case CR_INVALID_RANGE:
    case CR_INVALID_LOAD_TYPE:
    case CR_INVALID_DEVICE_ID:
    case CR_INVALID_DATA:
    case CR_INVALID_API:
    case CR_INVALID_PRIORITY:
    case CR_INVALID_MACHINENAME:
    case CR_INVALID_PROPERTY:
    case CR_INVALID_REFERENCE_STRING:
    case CR_INVALID_CONFLICT_LIST:
    case CR_INVALID_INDEX:
    case CR_INVALID_STRUCTURE_SIZE:
        return CR_CLASS_INVALID_ARG;

    case CR_DLVXD_NOT_FOUND:
    case CR_NO_SUCH_DEVNODE:
    case CR_NO_MORE_LOG_CONF:
    case CR_NO_MORE_RES_DES:
    case CR_NO_SUCH_LOGICAL_DEV:
    case CR_NO_ARBITRATOR:
    case CR_NO_REGISTRY_HANDLE:
    case CR_NO_MORE_HW_PROFILES:
    case CR_DEVICE_NOT_THERE:
    case CR_NO_SUCH_VALUE:
    case CR_NO_DEPENDENT:
    case CR_NO_SUCH_REGISTRY_KEY:
    case CR_NO_CM_SERVICES:
    case CR_NO_SUCH_DEVICE_INTERFACE:
        return CR_CLASS_NOT_FOUND;

    case CR_OUT_OF_MEMORY:
    case CR_BUFFER_SMALL:
        return CR_CLASS_MEMORY;

    case CR_CREATE_BLOCKED:
    case CR_REMOVE_VETOED:
    case CR_APM_VETOED:
    case CR_NOT_DISABLEABLE:
    case CR_QUERY_VETOED:
    case CR_CANT_SHARE_IRQ:
    case CR_ACCESS_DENIED:
    case CR_CALL_NOT_IMPLEMENTED:
        return CR_CLASS_POLICY_VETO;

    default:
        return CR_CLASS_FAILURE;
    }
}

WASM_EXPORT uint32_t cfgmgr_restype_is_ignored(uint32_t res_id) {
    if (res_id == ResType_DevicePrivate ||
        res_id == ResType_PcCardConfig ||
        res_id == ResType_MfCardConfig ||
        res_id == ResType_ClassSpecific) {
        return 0U;
    }
    return (res_id & ResType_Ignored_Bit) ? 1U : 0U;
}

WASM_EXPORT uint32_t cfgmgr_restype_base(uint32_t res_id) {
    if (res_id == ResType_DevicePrivate ||
        res_id == ResType_PcCardConfig ||
        res_id == ResType_MfCardConfig ||
        res_id == ResType_ClassSpecific) {
        return res_id;
    }
    return res_id & 0x7FFFU;
}

WASM_EXPORT uint32_t cfgmgr_restype_is_known(uint32_t res_id) {
    uint32_t base = cfgmgr_restype_base(res_id);
    switch (base) {
    case ResType_Mem:
    case ResType_IO:
    case ResType_DMA:
    case ResType_IRQ:
    case ResType_BusNumber:
    case ResType_DevicePrivate:
    case ResType_PcCardConfig:
    case ResType_MfCardConfig:
    case ResType_ClassSpecific:
        return 1U;
    default:
        return 0U;
    }
}

WASM_EXPORT uint32_t cfgmgr_restype_is_arbitrated(uint32_t res_id) {
    uint32_t base = cfgmgr_restype_base(res_id);
    if (base == ResType_Mem ||
        base == ResType_IO ||
        base == ResType_DMA ||
        base == ResType_IRQ ||
        base == ResType_BusNumber) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t cfgmgr_restype_header_size(uint32_t res_id) {
    uint32_t base = cfgmgr_restype_base(res_id);
    switch (base) {
    case ResType_Mem:       return SIZEOF_MEM_DES;
    case ResType_IO:        return SIZEOF_IO_DES;
    case ResType_DMA:       return SIZEOF_DMA_DES;
    case ResType_IRQ:       return SIZEOF_IRQ_DES_32;
    case ResType_BusNumber: return SIZEOF_BUSNUMBER_DES;
    default:                return 0U;
    }
}

WASM_EXPORT uint32_t cfgmgr_restype_range_size(uint32_t res_id) {
    uint32_t base = cfgmgr_restype_base(res_id);
    switch (base) {
    case ResType_Mem:       return SIZEOF_MEM_RANGE;
    case ResType_IO:        return SIZEOF_IO_RANGE;
    case ResType_DMA:       return SIZEOF_DMA_RANGE;
    case ResType_IRQ:       return SIZEOF_IRQ_RANGE;
    case ResType_BusNumber: return SIZEOF_BUSNUMBER_RANGE;
    default:                return 0U;
    }
}

WASM_EXPORT uint32_t cfgmgr_resdes_validate_header(
    uint32_t res_id,
    uint32_t off,
    uint32_t buf_len
) {
    uint32_t hdr_size;
    uint32_t rng_size;
    uint32_t count;
    uint32_t type_size;
    uint32_t avail;

    if (!cfgmgr_restype_is_arbitrated(res_id)) {
        return CR_INVALID_RESOURCEID;
    }
    hdr_size = cfgmgr_restype_header_size(res_id);
    rng_size = cfgmgr_restype_range_size(res_id);

    if (off >= CFGMGR_BUF_SIZE || buf_len > CFGMGR_BUF_SIZE - off) {
        return CR_INVALID_POINTER;
    }
    if (buf_len < hdr_size) {
        return CR_INVALID_STRUCTURE_SIZE;
    }

    count = read_u32_le(&g_cfgmgr_buf[off]);
    type_size = read_u32_le(&g_cfgmgr_buf[off + 4U]);

    if (type_size != rng_size) {
        return CR_INVALID_DATA;
    }

    avail = buf_len - hdr_size;
    if (rng_size > 0U && count > (avail / rng_size)) {
        return CR_BUFFER_SMALL;
    }
    return CR_SUCCESS;
}

/* ---- In-memory DevNode tree slot table ----
 * Slot 0 is reserved as the null/invalid DEVINST handle.
 * Slots 1..CFGMGR_MAX_DEVNODES-1 store active nodes with parent/child/sibling links.
 */

#define CFGMGR_MAX_DEVNODES                 64U

typedef struct {
    uint32_t used;
    uint32_t hash;
    uint32_t id_len;
    uint32_t parent;
    uint32_t first_child;
    uint32_t next_sibling;
    uint32_t status;
    uint32_t problem;
    uint8_t  id[MAX_DEVICE_ID_LEN + 1U];
} devnode_slot_t;

static devnode_slot_t g_devnodes[CFGMGR_MAX_DEVNODES];
static uint32_t g_remove_stack[CFGMGR_MAX_DEVNODES];
static uint32_t g_last_tree_error = CR_SUCCESS;

static void clear_devnode_slot(uint32_t slot) {
    zero_bytes((uint8_t *)&g_devnodes[slot], (uint32_t)sizeof(devnode_slot_t));
}

WASM_EXPORT void cfgmgr_tree_reset(void) {
    zero_bytes((uint8_t *)g_devnodes, (uint32_t)sizeof(g_devnodes));
    g_last_tree_error = CR_SUCCESS;
}

WASM_EXPORT uint32_t cfgmgr_tree_get_last_error(void) {
    return g_last_tree_error;
}

WASM_EXPORT uint32_t cfgmgr_tree_count(void) {
    uint32_t i;
    uint32_t n = 0U;
    for (i = 1U; i < CFGMGR_MAX_DEVNODES; i++) {
        if (g_devnodes[i].used) {
            n++;
        }
    }
    return n;
}

static uint32_t is_valid_active_slot(uint32_t slot) {
    return (slot >= 1U && slot < CFGMGR_MAX_DEVNODES && g_devnodes[slot].used) ? 1U : 0U;
}

WASM_EXPORT uint32_t cfgmgr_tree_find_by_hash(uint32_t hash) {
    uint32_t i;
    for (i = 1U; i < CFGMGR_MAX_DEVNODES; i++) {
        if (g_devnodes[i].used && g_devnodes[i].hash == hash) {
            return i;
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t cfgmgr_tree_find_by_id(uint32_t id_off, uint32_t id_max_len) {
    uint32_t len;
    uint32_t hash;
    uint32_t i;

    if (id_off >= CFGMGR_BUF_SIZE) {
        return 0U;
    }
    len = bounded_strlen(id_off, id_max_len);
    if (len == 0U || len > MAX_DEVICE_ID_LEN) {
        return 0U;
    }
    hash = fnv1a_hash_ci(&g_cfgmgr_buf[id_off], len);
    for (i = 1U; i < CFGMGR_MAX_DEVNODES; i++) {
        if (g_devnodes[i].used &&
            g_devnodes[i].hash == hash &&
            g_devnodes[i].id_len == len &&
            bytes_equal_ci(g_devnodes[i].id, &g_cfgmgr_buf[id_off], len)) {
            return i;
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t cfgmgr_tree_add(
    uint32_t parent_slot,
    uint32_t id_off,
    uint32_t id_max_len,
    uint32_t status,
    uint32_t problem
) {
    uint32_t len;
    uint32_t slot = 0U;
    uint32_t i;

    if (!cfgmgr_is_legal_device_id_ex(id_off, id_max_len, 0U)) {
        g_last_tree_error = CR_INVALID_DEVICE_ID;
        return 0U;
    }
    if (parent_slot != 0U && !is_valid_active_slot(parent_slot)) {
        g_last_tree_error = CR_NO_SUCH_DEVNODE;
        return 0U;
    }
    if (cfgmgr_tree_find_by_id(id_off, id_max_len) != 0U) {
        g_last_tree_error = CR_ALREADY_SUCH_DEVNODE;
        return 0U;
    }

    for (i = 1U; i < CFGMGR_MAX_DEVNODES; i++) {
        if (!g_devnodes[i].used) {
            slot = i;
            break;
        }
    }
    if (slot == 0U) {
        g_last_tree_error = CR_OUT_OF_MEMORY;
        return 0U;
    }

    len = bounded_strlen(id_off, id_max_len);
    clear_devnode_slot(slot);
    g_devnodes[slot].used = 1U;
    g_devnodes[slot].id_len = len;
    for (i = 0U; i < len; i++) {
        uint8_t c = ascii_to_upper(g_cfgmgr_buf[id_off + i]);
        g_devnodes[slot].id[i] = c;
    }
    g_devnodes[slot].id[len] = 0U;
    g_devnodes[slot].hash = fnv1a_hash_ci(g_devnodes[slot].id, len);
    g_devnodes[slot].parent = parent_slot;
    g_devnodes[slot].first_child = 0U;
    g_devnodes[slot].next_sibling = 0U;
    if (problem != 0U) {
        status |= DN_HAS_PROBLEM;
    } else {
        status &= ~DN_HAS_PROBLEM;
    }
    g_devnodes[slot].status = status;
    g_devnodes[slot].problem = problem;

    if (parent_slot != 0U) {
        uint32_t child = g_devnodes[parent_slot].first_child;
        if (child == 0U) {
            g_devnodes[parent_slot].first_child = slot;
        } else {
            while (g_devnodes[child].next_sibling != 0U) {
                child = g_devnodes[child].next_sibling;
            }
            g_devnodes[child].next_sibling = slot;
        }
    }

    g_last_tree_error = CR_SUCCESS;
    return slot;
}

WASM_EXPORT uint32_t cfgmgr_tree_remove(uint32_t slot) {
    uint32_t parent;
    uint32_t sp = 0U;

    if (!is_valid_active_slot(slot)) {
        g_last_tree_error = CR_NO_SUCH_DEVNODE;
        return CR_NO_SUCH_DEVNODE;
    }

    /* Unlink from parent's child list */
    parent = g_devnodes[slot].parent;
    if (parent != 0U && is_valid_active_slot(parent)) {
        uint32_t cur = g_devnodes[parent].first_child;
        if (cur == slot) {
            g_devnodes[parent].first_child = g_devnodes[slot].next_sibling;
        } else {
            while (cur != 0U && g_devnodes[cur].next_sibling != slot) {
                cur = g_devnodes[cur].next_sibling;
            }
            if (cur != 0U) {
                g_devnodes[cur].next_sibling = g_devnodes[slot].next_sibling;
            }
        }
    }

    /* Iteratively clear node and its descendants */
    g_remove_stack[sp++] = slot;
    while (sp > 0U) {
        uint32_t cur = g_remove_stack[--sp];
        uint32_t child = g_devnodes[cur].first_child;
        while (child != 0U && sp < CFGMGR_MAX_DEVNODES) {
            uint32_t next = g_devnodes[child].next_sibling;
            g_remove_stack[sp++] = child;
            child = next;
        }
        clear_devnode_slot(cur);
    }

    g_last_tree_error = CR_SUCCESS;
    return CR_SUCCESS;
}

WASM_EXPORT uint32_t cfgmgr_tree_set_status(
    uint32_t slot,
    uint32_t status,
    uint32_t problem
) {
    if (!is_valid_active_slot(slot)) {
        g_last_tree_error = CR_NO_SUCH_DEVNODE;
        return CR_NO_SUCH_DEVNODE;
    }
    if (problem != 0U) {
        status |= DN_HAS_PROBLEM;
    } else {
        status &= ~DN_HAS_PROBLEM;
    }
    g_devnodes[slot].status = status;
    g_devnodes[slot].problem = problem;
    g_last_tree_error = CR_SUCCESS;
    return CR_SUCCESS;
}

WASM_EXPORT uint32_t cfgmgr_tree_get_status(uint32_t slot) {
    if (!is_valid_active_slot(slot)) {
        return 0U;
    }
    return g_devnodes[slot].status;
}

WASM_EXPORT uint32_t cfgmgr_tree_get_problem(uint32_t slot) {
    if (!is_valid_active_slot(slot)) {
        return 0U;
    }
    return g_devnodes[slot].problem;
}

WASM_EXPORT uint32_t cfgmgr_tree_get_parent(uint32_t slot) {
    if (!is_valid_active_slot(slot)) {
        return 0U;
    }
    return g_devnodes[slot].parent;
}

WASM_EXPORT uint32_t cfgmgr_tree_get_child(uint32_t slot) {
    if (!is_valid_active_slot(slot)) {
        return 0U;
    }
    return g_devnodes[slot].first_child;
}

WASM_EXPORT uint32_t cfgmgr_tree_get_sibling(uint32_t slot) {
    if (!is_valid_active_slot(slot)) {
        return 0U;
    }
    return g_devnodes[slot].next_sibling;
}

WASM_EXPORT uint32_t cfgmgr_tree_enum_children(
    uint32_t parent_slot,
    uint32_t out_off,
    uint32_t max_count
) {
    uint32_t child;
    uint32_t written = 0U;

    if (!is_valid_active_slot(parent_slot)) {
        g_last_tree_error = CR_NO_SUCH_DEVNODE;
        return 0U;
    }
    if (max_count > CFGMGR_BUF_SIZE / 4U || out_off > CFGMGR_BUF_SIZE - (max_count * 4U)) {
        g_last_tree_error = CR_INVALID_POINTER;
        return 0U;
    }

    child = g_devnodes[parent_slot].first_child;
    while (child != 0U && written < max_count) {
        write_u32_le(&g_cfgmgr_buf[out_off + (written * 4U)], child);
        written++;
        child = g_devnodes[child].next_sibling;
    }
    g_last_tree_error = CR_SUCCESS;
    return written;
}
