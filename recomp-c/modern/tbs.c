/*
 * Modern Windows tbs.dll (TPM Base Services) and TCG TPM 2.0 command/response
 * framing core ported to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows TBS SDK headers: tbs.h, winerror.h
 *       TBS_RESULT codes, TBS_CONTEXT_PARAMS, TBS_CONTEXT_PARAMS2,
 *       TPM_DEVICE_INFO, TBS_COMMAND_LOCALITY, TBS_COMMAND_PRIORITY,
 *       Tbsi_Context_Create, Tbsip_Context_Close, Tbsi_GetDeviceInfo,
 *       Tbsip_Cancel_Commands, Tbsip_Submit_Command, Tbsi_Get_TCG_Log.
 *   - TCG TPM 2.0 Library Specification, Part 1 (Architecture),
 *     Part 2 (Structures), and Part 3 (Commands):
 *       10-byte big-endian command/response header framing,
 *       TPM_ST_* structure tags, TPM_CC_* command codes,
 *       TPM_RC_* format-0/format-1/warning/vendor response code layout,
 *       TPM_CAP_* capabilities, TPM_PT_* properties, TPM_ALG_* algorithm IDs,
 *       TPM_HT_* handle types, TPM_RH_* permanent handles, TPMA_SESSION_*,
 *       TPMA_NV_*, TPMS_PCR_SELECTION bitmap helpers, password auth session
 *       command framing, and Startup/Shutdown/SelfTest/GetRandom/GetCapability/
 *       PCR_Read/FlushContext builders.
 *   - TCG TPM 1.2 Main Specification Part 2/3:
 *       TPM_TAG_* tags, TPM_ORD_* ordinals, and 1.2 Startup/SelfTestFull/
 *       GetRandom/GetCapability/PCR_Read builders.
 *   - Repo cross-check: no prior tbs.dll implementation exists in
 *     src/nt/x86hle/.
 *
 * Standalone freestanding wasm32 build: 0 imports, 0 warnings, static pools.
 * Honest device behavior: no fake TPM hardware, no fabricated random bytes
 * or PCR digests. Plain ASCII only. All 8-bit JS-callable parameters use BYTE.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / TBS base types (ILP32 wasm32 layout matching x86) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t UINT16;
typedef uint32_t UINT32;
typedef uint64_t UINT64;
typedef uint32_t DWORD;
typedef uint32_t TBS_RESULT;
typedef uint32_t TBS_HCONTEXT;
typedef uint32_t TBS_COMMAND_LOCALITY;
typedef uint32_t TBS_COMMAND_PRIORITY;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Windows TBS SDK return codes (tbs.h / winerror.h) ---- */

#define TBS_SUCCESS                    ((TBS_RESULT)0x00000000u)
#define TBS_E_INTERNAL_ERROR           ((TBS_RESULT)0x80284001u)
#define TBS_E_BAD_PARAMETER            ((TBS_RESULT)0x80284002u)
#define TBS_E_INVALID_OUTPUT_POINTER   ((TBS_RESULT)0x80284003u)
#define TBS_E_INVALID_CONTEXT          ((TBS_RESULT)0x80284004u)
#define TBS_E_INSUFFICIENT_BUFFER      ((TBS_RESULT)0x80284005u)
#define TBS_E_IOERROR                  ((TBS_RESULT)0x80284006u)
#define TBS_E_INVALID_CONTEXT_PARAM    ((TBS_RESULT)0x80284007u)
#define TBS_E_SERVICE_NOT_RUNNING      ((TBS_RESULT)0x80284008u)
#define TBS_E_TOO_MANY_TBS_CONTEXTS    ((TBS_RESULT)0x80284009u)
#define TBS_E_TOO_MANY_RESOURCES       ((TBS_RESULT)0x8028400Au)
#define TBS_E_SERVICE_START_PENDING    ((TBS_RESULT)0x8028400Bu)
#define TBS_E_PPI_NOT_SUPPORTED        ((TBS_RESULT)0x8028400Cu)
#define TBS_E_COMMAND_CANCELED         ((TBS_RESULT)0x8028400Du)
#define TBS_E_BUFFER_TOO_LARGE         ((TBS_RESULT)0x8028400Eu)
#define TBS_E_TPM_NOT_FOUND            ((TBS_RESULT)0x8028400Fu)
#define TBS_E_SERVICE_DISABLED         ((TBS_RESULT)0x80284010u)
#define TBS_E_NO_EVENT_LOG             ((TBS_RESULT)0x80284011u)
#define TBS_E_ACCESS_DENIED            ((TBS_RESULT)0x80284012u)
#define TBS_E_PROVISIONING_NOT_ALLOWED ((TBS_RESULT)0x80284013u)
#define TBS_E_PPI_FUNCTION_UNSUPPORTED ((TBS_RESULT)0x80284014u)
#define TBS_E_OWNERAUTH_NOT_FOUND      ((TBS_RESULT)0x80284015u)
#define TBS_E_PROVISIONING_INCOMPLETE  ((TBS_RESULT)0x80284016u)

/* ---- TBS context/device constants (tbs.h) ---- */

#define TBS_CONTEXT_VERSION_ONE   1u
#define TBS_CONTEXT_VERSION_TWO   2u

#define TBS_PARAMS2_REQUEST_RAW   0x00000001u
#define TBS_PARAMS2_INCLUDE_TPM12 0x00000002u
#define TBS_PARAMS2_INCLUDE_TPM20 0x00000004u
#define TBS_PARAMS2_VALID_MASK    0x00000007u

#define TPM_VERSION_UNKNOWN       0u
#define TPM_VERSION_12            1u
#define TPM_VERSION_20            2u

#define TPM_IFTYPE_UNKNOWN        0u
#define TPM_IFTYPE_1              1u
#define TPM_IFTYPE_TRUSTZONE      2u
#define TPM_IFTYPE_HW             3u
#define TPM_IFTYPE_EMULATOR       4u
#define TPM_IFTYPE_SPB            5u

#define TBS_COMMAND_LOCALITY_ZERO  0u
#define TBS_COMMAND_LOCALITY_ONE   1u
#define TBS_COMMAND_LOCALITY_TWO   2u
#define TBS_COMMAND_LOCALITY_THREE 3u
#define TBS_COMMAND_LOCALITY_FOUR  4u

#define TBS_COMMAND_PRIORITY_LOW    100u
#define TBS_COMMAND_PRIORITY_NORMAL 200u
#define TBS_COMMAND_PRIORITY_HIGH   300u
#define TBS_COMMAND_PRIORITY_SYSTEM 400u
#define TBS_COMMAND_PRIORITY_MAX    0x80000000u

#define TBS_MAX_CONTEXTS            16u
#define TBS_HEADER_SIZE             10u
#define TBS_MAX_COMMAND_SIZE        4096u
#define TBS_HANDLE_MAGIC_BASE       0x54420001u

/* ---- TCG TPM 2.0 / 1.2 structure tags (Part 2, Table 19) ---- */

#define TPM_ST_RSP_COMMAND          0x00C4u
#define TPM_ST_NULL                 0x8000u
#define TPM_ST_NO_SESSIONS          0x8001u
#define TPM_ST_SESSIONS             0x8002u
#define TPM_ST_ATTEST_NV            0x8014u
#define TPM_ST_ATTEST_COMMAND_AUDIT 0x8015u
#define TPM_ST_ATTEST_SESSION_AUDIT 0x8016u
#define TPM_ST_ATTEST_CERTIFY       0x8017u
#define TPM_ST_ATTEST_QUOTE         0x8018u
#define TPM_ST_ATTEST_TIME          0x8019u
#define TPM_ST_ATTEST_CREATION      0x801Au
#define TPM_ST_CREATION             0x8021u
#define TPM_ST_VERIFIED             0x8022u
#define TPM_ST_AUTH_SECRET          0x8023u
#define TPM_ST_HASHCHECK            0x8024u
#define TPM_ST_AUTH_SIGNED          0x8025u

#define TPM_TAG_RQU_COMMAND         0x00C1u
#define TPM_TAG_RQU_AUTH1_COMMAND   0x00C2u
#define TPM_TAG_RQU_AUTH2_COMMAND   0x00C3u
#define TPM_TAG_RSP_COMMAND         0x00C4u
#define TPM_TAG_RSP_AUTH1_COMMAND   0x00C5u
#define TPM_TAG_RSP_AUTH2_COMMAND   0x00C6u

/* ---- TCG TPM 2.0 command codes (Part 2, Table 12) ---- */

#define TPM_CC_NV_UndefineSpaceSpecial 0x0000011Fu
#define TPM_CC_EvictControl            0x00000120u
#define TPM_CC_HierarchyControl        0x00000121u
#define TPM_CC_NV_UndefineSpace        0x00000122u
#define TPM_CC_Clear                   0x00000126u
#define TPM_CC_ClearControl            0x00000127u
#define TPM_CC_ClockSet                0x00000128u
#define TPM_CC_NV_DefineSpace          0x0000012Au
#define TPM_CC_PCR_Allocate            0x0000012Bu
#define TPM_CC_CreatePrimary           0x00000131u
#define TPM_CC_NV_Write                0x00000137u
#define TPM_CC_NV_WriteLock            0x00000138u
#define TPM_CC_SelfTest                0x00000143u
#define TPM_CC_Startup                 0x00000144u
#define TPM_CC_Shutdown                0x00000145u
#define TPM_CC_NV_Read                 0x0000014Eu
#define TPM_CC_NV_ReadLock             0x0000014Fu
#define TPM_CC_Create                  0x00000153u
#define TPM_CC_Load                    0x00000157u
#define TPM_CC_Quote                   0x00000158u
#define TPM_CC_Sign                    0x0000015Du
#define TPM_CC_ContextLoad             0x00000161u
#define TPM_CC_ContextSave             0x00000162u
#define TPM_CC_FlushContext            0x00000165u
#define TPM_CC_NV_ReadPublic           0x00000169u
#define TPM_CC_ReadPublic              0x00000173u
#define TPM_CC_StartAuthSession        0x00000176u
#define TPM_CC_VerifySignature         0x00000177u
#define TPM_CC_GetCapability           0x0000017Au
#define TPM_CC_GetRandom               0x0000017Bu
#define TPM_CC_Hash                    0x0000017Du
#define TPM_CC_PCR_Read                0x0000017Eu
#define TPM_CC_PCR_Extend              0x00000182u
#define TPM_CC_VENDOR_MASK             0x20000000u
#define TPM_CC_Vendor_TCG_Test         0x20000000u
#define TPM_CC_FIRST                   0x0000011Fu
#define TPM_CC_LAST                    0x0000019Fu

/* ---- TCG TPM 1.2 command ordinals ---- */

#define TPM_ORD_Extend                 0x00000014u
#define TPM_ORD_PCRRead                0x00000015u
#define TPM_ORD_GetRandom              0x00000046u
#define TPM_ORD_SelfTestFull           0x00000050u
#define TPM_ORD_ContinueSelfTest       0x00000053u
#define TPM_ORD_GetCapability          0x00000065u
#define TPM_ORD_Startup                0x00000099u
#define TPM_ORD_NV_WriteValue          0x000000CDu
#define TPM_ORD_NV_ReadValue           0x000000CFu

/* ---- Startup types ---- */

#define TPM_SU_CLEAR                   0x0000u
#define TPM_SU_STATE                   0x0001u

#define TPM_ST_CLEAR_12                0x0001u
#define TPM_ST_STATE_12                0x0002u
#define TPM_ST_DEACTIVATED_12          0x0003u

/* ---- TPM 2.0 capability types and properties ---- */

#define TPM_CAP_ALGS                   0x00000000u
#define TPM_CAP_HANDLES                0x00000001u
#define TPM_CAP_COMMANDS               0x00000002u
#define TPM_CAP_PP_COMMANDS            0x00000003u
#define TPM_CAP_AUDIT_COMMANDS         0x00000004u
#define TPM_CAP_PCRS                   0x00000005u
#define TPM_CAP_TPM_PROPERTIES         0x00000006u
#define TPM_CAP_PCR_PROPERTIES         0x00000007u
#define TPM_CAP_ECC_CURVES             0x00000008u
#define TPM_CAP_AUTH_POLICIES          0x00000009u
#define TPM_CAP_ACT                    0x0000000Au
#define TPM_CAP_VENDOR_PROPERTY        0x00000100u

#define TPM_PT_FAMILY_INDICATOR        0x00000100u
#define TPM_PT_LEVEL                   0x00000101u
#define TPM_PT_REVISION                0x00000102u
#define TPM_PT_MANUFACTURER            0x00000105u
#define TPM_PT_FIRMWARE_VERSION_1      0x0000010Bu
#define TPM_PT_PCR_COUNT               0x00000112u
#define TPM_PT_MAX_COMMAND_SIZE        0x0000011Eu
#define TPM_PT_MAX_RESPONSE_SIZE       0x0000011Fu

/* ---- TPM 2.0 algorithm IDs ---- */

#define TPM_ALG_ERROR                  0x0000u
#define TPM_ALG_RSA                    0x0001u
#define TPM_ALG_SHA1                   0x0004u
#define TPM_ALG_AES                    0x0006u
#define TPM_ALG_KEYEDHASH              0x0008u
#define TPM_ALG_SHA256                 0x000Bu
#define TPM_ALG_SHA384                 0x000Cu
#define TPM_ALG_SHA512                 0x000Du
#define TPM_ALG_NULL                   0x0010u
#define TPM_ALG_SM3_256                0x0012u
#define TPM_ALG_ECC                    0x0023u
#define TPM_ALG_SHA3_256               0x0027u
#define TPM_ALG_SHA3_384               0x0028u
#define TPM_ALG_SHA3_512               0x0029u

/* ---- Handle types and permanent handles ---- */

#define TPM_HT_PCR                     0x00u
#define TPM_HT_NV_INDEX                0x01u
#define TPM_HT_HMAC_SESSION            0x02u
#define TPM_HT_POLICY_SESSION          0x03u
#define TPM_HT_PERMANENT               0x40u
#define TPM_HT_TRANSIENT               0x80u
#define TPM_HT_PERSISTENT              0x81u
#define TPM_HT_AC                      0x90u

#define TPM_RH_SRK                     0x40000000u
#define TPM_RH_OWNER                   0x40000001u
#define TPM_RH_REVOKE                  0x40000002u
#define TPM_RH_TRANSPORT               0x40000003u
#define TPM_RH_OPERATOR                0x40000004u
#define TPM_RH_ADMIN                   0x40000005u
#define TPM_RH_EK                      0x40000006u
#define TPM_RH_NULL                    0x40000007u
#define TPM_RH_UNASSIGNED              0x40000008u
#define TPM_RS_PW                      0x40000009u
#define TPM_RH_LOCKOUT                 0x4000000Au
#define TPM_RH_ENDORSEMENT             0x4000000Bu
#define TPM_RH_PLATFORM                0x4000000Cu
#define TPM_RH_PLATFORM_NV             0x4000000Du
#define TPM_RH_FW_OWNER                0x40000140u

/* ---- Session and NV attributes ---- */

#define TPMA_SESSION_CONTINUESESSION   0x01u
#define TPMA_SESSION_AUDITEXCLUSIVE    0x02u
#define TPMA_SESSION_AUDITRESET        0x04u
#define TPMA_SESSION_DECRYPT           0x20u
#define TPMA_SESSION_ENCRYPT           0x40u
#define TPMA_SESSION_AUDIT             0x80u

#define TPMA_NV_PPWRITE                0x00000001u
#define TPMA_NV_OWNERWRITE             0x00000002u
#define TPMA_NV_AUTHWRITE              0x00000004u
#define TPMA_NV_POLICYWRITE            0x00000008u
#define TPMA_NV_COUNTER                0x00000010u
#define TPMA_NV_BITS                   0x00000020u
#define TPMA_NV_EXTEND                 0x00000040u
#define TPMA_NV_POLICY_DELETE          0x00000400u
#define TPMA_NV_WRITELOCKED            0x00000800u
#define TPMA_NV_WRITEALL               0x00001000u
#define TPMA_NV_WRITEDEFINE            0x00002000u
#define TPMA_NV_WRITE_STCLEAR          0x00004000u
#define TPMA_NV_GLOBALLOCK             0x00008000u
#define TPMA_NV_PPREAD                 0x00010000u
#define TPMA_NV_OWNERREAD              0x00020000u
#define TPMA_NV_AUTHREAD               0x00040000u
#define TPMA_NV_POLICYREAD             0x00080000u
#define TPMA_NV_NO_DA                  0x02000000u
#define TPMA_NV_ORDERLY                0x04000000u
#define TPMA_NV_CLEAR_STCLEAR          0x08000000u
#define TPMA_NV_READLOCKED             0x10000000u
#define TPMA_NV_WRITTEN                0x20000000u
#define TPMA_NV_PLATFORMCREATE         0x40000000u
#define TPMA_NV_READ_STCLEAR           0x80000000u

#define TPM_PCR_COUNT_MAX              24u
#define TPM_PCR_SELECT_MIN             3u
#define TPM_PCR_SELECT_MAX             4u

/* ---- TPM 2.0 response codes (Part 2, Section 6.6, Table 17) ---- */

#define TPM_RC_SUCCESS                 0x000u
#define TPM_RC_BAD_TAG                 0x01Eu

#define RC_VER1                        0x100u
#define RC_FMT1                        0x080u
#define RC_WARN                        0x900u
#define RC_VENDOR_BIT                  0x400u
#define RC_MAX_FM0                     0x07Fu

#define TPM_RC_INITIALIZE              (RC_VER1 + 0x000u)
#define TPM_RC_FAILURE                 (RC_VER1 + 0x001u)
#define TPM_RC_SEQUENCE                (RC_VER1 + 0x003u)
#define TPM_RC_PRIVATE                 (RC_VER1 + 0x00Bu)
#define TPM_RC_HMAC                    (RC_VER1 + 0x019u)
#define TPM_RC_DISABLED                (RC_VER1 + 0x020u)
#define TPM_RC_EXCLUSIVE               (RC_VER1 + 0x021u)
#define TPM_RC_AUTH_TYPE               (RC_VER1 + 0x024u)
#define TPM_RC_AUTH_MISSING            (RC_VER1 + 0x025u)
#define TPM_RC_POLICY                  (RC_VER1 + 0x026u)
#define TPM_RC_PCR                     (RC_VER1 + 0x027u)
#define TPM_RC_PCR_CHANGED             (RC_VER1 + 0x028u)
#define TPM_RC_UPGRADE                 (RC_VER1 + 0x02Du)
#define TPM_RC_TOO_MANY_CONTEXTS       (RC_VER1 + 0x02Eu)
#define TPM_RC_AUTH_UNAVAILABLE        (RC_VER1 + 0x02Fu)
#define TPM_RC_REBOOT                  (RC_VER1 + 0x030u)
#define TPM_RC_UNBALANCED              (RC_VER1 + 0x031u)
#define TPM_RC_COMMAND_SIZE            (RC_VER1 + 0x042u)
#define TPM_RC_COMMAND_CODE            (RC_VER1 + 0x043u)
#define TPM_RC_AUTHSIZE                (RC_VER1 + 0x044u)
#define TPM_RC_AUTH_CONTEXT            (RC_VER1 + 0x045u)
#define TPM_RC_NV_RANGE                (RC_VER1 + 0x046u)
#define TPM_RC_NV_SIZE                 (RC_VER1 + 0x047u)
#define TPM_RC_NV_LOCKED               (RC_VER1 + 0x048u)
#define TPM_RC_NV_AUTHORIZATION        (RC_VER1 + 0x049u)
#define TPM_RC_NV_UNINITIALIZED        (RC_VER1 + 0x04Au)
#define TPM_RC_NV_SPACE                (RC_VER1 + 0x04Bu)
#define TPM_RC_NV_DEFINED              (RC_VER1 + 0x04Cu)
#define TPM_RC_BAD_CONTEXT             (RC_VER1 + 0x050u)
#define TPM_RC_CPHASH                  (RC_VER1 + 0x051u)
#define TPM_RC_PARENT                  (RC_VER1 + 0x052u)
#define TPM_RC_NEEDS_TEST              (RC_VER1 + 0x053u)
#define TPM_RC_NO_RESULT               (RC_VER1 + 0x054u)
#define TPM_RC_SENSITIVE               (RC_VER1 + 0x055u)

#define TPM_RC_ASYMMETRIC              (RC_FMT1 + 0x001u)
#define TPM_RC_ATTRIBUTES              (RC_FMT1 + 0x002u)
#define TPM_RC_HASH                    (RC_FMT1 + 0x003u)
#define TPM_RC_VALUE                   (RC_FMT1 + 0x004u)
#define TPM_RC_HIERARCHY               (RC_FMT1 + 0x005u)
#define TPM_RC_KEY_SIZE                (RC_FMT1 + 0x007u)
#define TPM_RC_MGF                     (RC_FMT1 + 0x008u)
#define TPM_RC_MODE                    (RC_FMT1 + 0x009u)
#define TPM_RC_TYPE                    (RC_FMT1 + 0x00Au)
#define TPM_RC_HANDLE                  (RC_FMT1 + 0x00Bu)
#define TPM_RC_KDF                     (RC_FMT1 + 0x00Cu)
#define TPM_RC_RANGE                   (RC_FMT1 + 0x00Du)
#define TPM_RC_AUTH_FAIL               (RC_FMT1 + 0x00Eu)
#define TPM_RC_NONCE                   (RC_FMT1 + 0x00Fu)
#define TPM_RC_PP                      (RC_FMT1 + 0x010u)
#define TPM_RC_SCHEME                  (RC_FMT1 + 0x012u)
#define TPM_RC_SIZE                    (RC_FMT1 + 0x015u)
#define TPM_RC_SYMMETRIC               (RC_FMT1 + 0x016u)
#define TPM_RC_TAG                     (RC_FMT1 + 0x017u)
#define TPM_RC_SELECTOR                (RC_FMT1 + 0x018u)
#define TPM_RC_INSUFFICIENT            (RC_FMT1 + 0x01Au)
#define TPM_RC_SIGNATURE               (RC_FMT1 + 0x01Bu)
#define TPM_RC_KEY                     (RC_FMT1 + 0x01Cu)
#define TPM_RC_POLICY_FAIL             (RC_FMT1 + 0x01Du)
#define TPM_RC_INTEGRITY               (RC_FMT1 + 0x01Fu)
#define TPM_RC_TICKET                  (RC_FMT1 + 0x020u)
#define TPM_RC_RESERVED_BITS           (RC_FMT1 + 0x021u)
#define TPM_RC_BAD_AUTH                (RC_FMT1 + 0x022u)
#define TPM_RC_EXPIRED                 (RC_FMT1 + 0x023u)
#define TPM_RC_POLICY_CC               (RC_FMT1 + 0x024u)
#define TPM_RC_BINDING                 (RC_FMT1 + 0x025u)
#define TPM_RC_CURVE                   (RC_FMT1 + 0x026u)
#define TPM_RC_ECC_POINT               (RC_FMT1 + 0x027u)

#define TPM_RC_CONTEXT_GAP             (RC_WARN + 0x001u)
#define TPM_RC_OBJECT_MEMORY           (RC_WARN + 0x002u)
#define TPM_RC_SESSION_MEMORY          (RC_WARN + 0x003u)
#define TPM_RC_MEMORY                  (RC_WARN + 0x004u)
#define TPM_RC_SESSION_HANDLES         (RC_WARN + 0x005u)
#define TPM_RC_OBJECT_HANDLES          (RC_WARN + 0x006u)
#define TPM_RC_LOCALITY                (RC_WARN + 0x007u)
#define TPM_RC_YIELDED                 (RC_WARN + 0x008u)
#define TPM_RC_CANCELED                (RC_WARN + 0x009u)
#define TPM_RC_TESTING                 (RC_WARN + 0x00Au)
#define TPM_RC_REFERENCE_H0            (RC_WARN + 0x010u)
#define TPM_RC_REFERENCE_S0            (RC_WARN + 0x018u)
#define TPM_RC_RETRY                   (RC_WARN + 0x022u)
#define TPM_RC_NV_RATE                 (RC_WARN + 0x020u)
#define TPM_RC_LOCKOUT                 (RC_WARN + 0x021u)
#define TPM_RC_NV_UNAVAILABLE          (RC_WARN + 0x023u)

#define TPM_RC_H                       0x000u
#define TPM_RC_P                       0x040u
#define TPM_RC_S                       0x800u
#define TPM_RC_N_MASK                  0x700u

/* Decoded RC class constants for tbs_rc_decode */
#define TBS_RC_CLASS_SUCCESS           0u
#define TBS_RC_CLASS_TPM12             1u
#define TBS_RC_CLASS_VER1              2u
#define TBS_RC_CLASS_WARN              3u
#define TBS_RC_CLASS_FMT1              4u
#define TBS_RC_CLASS_VENDOR            5u

/* Decoded FMT1 index kind constants for tbs_rc_decode */
#define TBS_RC_KIND_NONE               0u
#define TBS_RC_KIND_HANDLE             1u
#define TBS_RC_KIND_PARAM              2u
#define TBS_RC_KIND_SESSION            3u

/* ---- ABI structs matching tbs.h on x86/wasm32 ---- */

typedef struct {
    UINT32 version;
} TBS_CONTEXT_PARAMS;

typedef struct {
    UINT32 version;
    UINT32 asUINT32;
} TBS_CONTEXT_PARAMS2;

typedef struct {
    UINT32 structVersion;
    UINT32 tpmVersion;
    UINT32 tpmInterfaceType;
    UINT32 tpmImpRevision;
} TPM_DEVICE_INFO;

/* ---- Internal state (static pools only, zero dynamic alloc) ---- */

typedef struct {
    UINT32 in_use;
    UINT32 generation;
    UINT32 handle;
    UINT32 version;
    UINT32 flags;
    UINT32 canceled;
    UINT32 cancel_count;
    UINT32 submit_count;
} TbsContextSlot;

static TbsContextSlot g_contexts[TBS_MAX_CONTEXTS];
static UINT32 g_next_gen = 1u;
static TPM_DEVICE_INFO g_device_info = {
    1u,                  /* structVersion */
    TPM_VERSION_UNKNOWN, /* tpmVersion: honest default, no hardware attached */
    TPM_IFTYPE_UNKNOWN,  /* tpmInterfaceType */
    0u                   /* tpmImpRevision */
};

static BYTE g_scratch[16384];
static UINT32 g_scratch_pos = 0u;

/* ---- Freestanding byte/endian helpers ---- */

INTERNAL void mem_zero(void *dst, UINT32 n) {
    BYTE *p = (BYTE *)dst;
    for (UINT32 i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

INTERNAL void mem_copy(void *dst, const void *src, UINT32 n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    for (UINT32 i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL UINT16 be16_read(const BYTE *p) {
    return (UINT16)(((UINT16)p[0] << 8) | (UINT16)p[1]);
}

INTERNAL UINT32 be32_read(const BYTE *p) {
    return ((UINT32)p[0] << 24) |
           ((UINT32)p[1] << 16) |
           ((UINT32)p[2] << 8)  |
           ((UINT32)p[3]);
}

INTERNAL void be16_write(BYTE *p, UINT16 v) {
    p[0] = (BYTE)((v >> 8) & 0xFFu);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void be32_write(BYTE *p, UINT32 v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL TbsContextSlot *find_context(TBS_HCONTEXT hContext) {
    if (hContext < TBS_HANDLE_MAGIC_BASE) {
        return NULL;
    }
    for (UINT32 i = 0u; i < TBS_MAX_CONTEXTS; i++) {
        if (g_contexts[i].in_use && g_contexts[i].handle == hContext) {
            return &g_contexts[i];
        }
    }
    return NULL;
}

/* ---- Static scratch allocator (for zero-import callers / tests) ---- */

WASM_EXPORT void tbs_scratch_reset(void) {
    g_scratch_pos = 0u;
}

WASM_EXPORT void *tbs_scratch_alloc(UINT32 size) {
    UINT32 aligned = (size + 7u) & ~7u;
    if (aligned == 0u) {
        aligned = 8u;
    }
    if (aligned > (UINT32)sizeof(g_scratch) - g_scratch_pos) {
        return NULL;
    }
    void *ptr = &g_scratch[g_scratch_pos];
    mem_zero(ptr, aligned);
    g_scratch_pos += aligned;
    return ptr;
}

/* ---- Context pool management helpers ---- */

WASM_EXPORT void tbs_reset_all_contexts(void) {
    mem_zero(g_contexts, (UINT32)sizeof(g_contexts));
    g_next_gen = 1u;
}

WASM_EXPORT UINT32 tbs_get_active_context_count(void) {
    UINT32 count = 0u;
    for (UINT32 i = 0u; i < TBS_MAX_CONTEXTS; i++) {
        if (g_contexts[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT TBS_RESULT tbs_get_context_info(
    TBS_HCONTEXT hContext,
    UINT32 *out_version,
    UINT32 *out_flags,
    UINT32 *out_cancel_count,
    UINT32 *out_submit_count
) {
    TbsContextSlot *slot = find_context(hContext);
    if (slot == NULL) {
        return TBS_E_INVALID_CONTEXT;
    }
    if (out_version != NULL) {
        *out_version = slot->version;
    }
    if (out_flags != NULL) {
        *out_flags = slot->flags;
    }
    if (out_cancel_count != NULL) {
        *out_cancel_count = slot->cancel_count;
    }
    if (out_submit_count != NULL) {
        *out_submit_count = slot->submit_count;
    }
    return TBS_SUCCESS;
}

WASM_EXPORT TBS_RESULT tbs_set_tpm_device_info(
    UINT32 tpm_version,
    UINT32 interface_type,
    UINT32 imp_revision
) {
    if (tpm_version > TPM_VERSION_20 || interface_type > TPM_IFTYPE_SPB) {
        return TBS_E_BAD_PARAMETER;
    }
    g_device_info.structVersion = 1u;
    g_device_info.tpmVersion = tpm_version;
    g_device_info.tpmInterfaceType = interface_type;
    g_device_info.tpmImpRevision = imp_revision;
    return TBS_SUCCESS;
}

/* ---- Tag / command / handle / locality / priority classifiers ---- */

WASM_EXPORT BOOL tbs_header_is_tpm2_tag(UINT16 tag) {
    return (tag == TPM_ST_NO_SESSIONS ||
            tag == TPM_ST_SESSIONS ||
            tag == TPM_ST_RSP_COMMAND) ? TRUE : FALSE;
}

WASM_EXPORT BOOL tbs_header_is_tpm12_tag(UINT16 tag) {
    return (tag == TPM_TAG_RQU_COMMAND ||
            tag == TPM_TAG_RQU_AUTH1_COMMAND ||
            tag == TPM_TAG_RQU_AUTH2_COMMAND ||
            tag == TPM_TAG_RSP_COMMAND ||
            tag == TPM_TAG_RSP_AUTH1_COMMAND ||
            tag == TPM_TAG_RSP_AUTH2_COMMAND) ? TRUE : FALSE;
}

WASM_EXPORT BOOL tbs_header_has_sessions(UINT16 tag) {
    return (tag == TPM_ST_SESSIONS ||
            tag == TPM_TAG_RQU_AUTH1_COMMAND ||
            tag == TPM_TAG_RQU_AUTH2_COMMAND ||
            tag == TPM_TAG_RSP_AUTH1_COMMAND ||
            tag == TPM_TAG_RSP_AUTH2_COMMAND) ? TRUE : FALSE;
}

WASM_EXPORT BOOL tbs_header_is_vendor_cc(UINT32 cc) {
    return (cc & TPM_CC_VENDOR_MASK) != 0u ? TRUE : FALSE;
}

WASM_EXPORT UINT32 tbs_handle_type(UINT32 handle) {
    return (handle >> 24) & 0xFFu;
}

WASM_EXPORT BOOL tbs_is_valid_locality(TBS_COMMAND_LOCALITY locality) {
    return locality <= TBS_COMMAND_LOCALITY_FOUR ? TRUE : FALSE;
}

WASM_EXPORT BOOL tbs_is_valid_priority(TBS_COMMAND_PRIORITY priority) {
    if (priority == TBS_COMMAND_PRIORITY_LOW ||
        priority == TBS_COMMAND_PRIORITY_NORMAL ||
        priority == TBS_COMMAND_PRIORITY_HIGH ||
        priority == TBS_COMMAND_PRIORITY_SYSTEM ||
        priority == TBS_COMMAND_PRIORITY_MAX) {
        return TRUE;
    }
    return FALSE;
}

WASM_EXPORT UINT32 tbs_hash_digest_size(UINT16 alg_id) {
    switch (alg_id) {
        case TPM_ALG_SHA1:     return 20u;
        case TPM_ALG_SHA256:   return 32u;
        case TPM_ALG_SHA384:   return 48u;
        case TPM_ALG_SHA512:   return 64u;
        case TPM_ALG_SM3_256:  return 32u;
        case TPM_ALG_SHA3_256: return 32u;
        case TPM_ALG_SHA3_384: return 48u;
        case TPM_ALG_SHA3_512: return 64u;
        default:               return 0u;
    }
}

/* ---- 10-byte big-endian TPM command/response header framing ---- */

WASM_EXPORT TBS_RESULT tbs_pack_header(
    BYTE *out,
    UINT32 out_cap,
    UINT16 tag,
    UINT32 command_size,
    UINT32 code
) {
    if (out == NULL) {
        return TBS_E_INVALID_OUTPUT_POINTER;
    }
    if (out_cap < TBS_HEADER_SIZE) {
        return TBS_E_INSUFFICIENT_BUFFER;
    }
    if (command_size < TBS_HEADER_SIZE || command_size > TBS_MAX_COMMAND_SIZE) {
        return TBS_E_BAD_PARAMETER;
    }
    be16_write(out + 0u, tag);
    be32_write(out + 2u, command_size);
    be32_write(out + 6u, code);
    return TBS_SUCCESS;
}

WASM_EXPORT TBS_RESULT tbs_parse_header(
    const BYTE *buf,
    UINT32 buf_len,
    UINT16 *out_tag,
    UINT32 *out_size,
    UINT32 *out_code
) {
    if (buf == NULL) {
        return TBS_E_BAD_PARAMETER;
    }
    if (buf_len < TBS_HEADER_SIZE) {
        return TBS_E_INSUFFICIENT_BUFFER;
    }
    if (out_tag != NULL) {
        *out_tag = be16_read(buf + 0u);
    }
    if (out_size != NULL) {
        *out_size = be32_read(buf + 2u);
    }
    if (out_code != NULL) {
        *out_code = be32_read(buf + 6u);
    }
    return TBS_SUCCESS;
}

WASM_EXPORT TBS_RESULT tbs_validate_command_header(
    const BYTE *buf,
    UINT32 buf_len,
    UINT32 allowed_tpm_mask
) {
    if (buf == NULL || buf_len < TBS_HEADER_SIZE) {
        return TBS_E_BAD_PARAMETER;
    }
    if (buf_len > TBS_MAX_COMMAND_SIZE) {
        return TBS_E_BUFFER_TOO_LARGE;
    }
    UINT16 tag = be16_read(buf + 0u);
    UINT32 size = be32_read(buf + 2u);
    UINT32 cc = be32_read(buf + 6u);

    if (size < TBS_HEADER_SIZE || size > TBS_MAX_COMMAND_SIZE) {
        return TBS_E_BAD_PARAMETER;
    }
    if (size != buf_len) {
        return TBS_E_BAD_PARAMETER;
    }

    UINT32 allow_12 = (allowed_tpm_mask & TBS_PARAMS2_INCLUDE_TPM12) != 0u;
    UINT32 allow_20 = (allowed_tpm_mask & TBS_PARAMS2_INCLUDE_TPM20) != 0u;
    if (!allow_12 && !allow_20) {
        allow_20 = 1u;
    }

    if (tag == TPM_ST_NO_SESSIONS || tag == TPM_ST_SESSIONS) {
        if (!allow_20) {
            return TBS_E_BAD_PARAMETER;
        }
        /* Reject reserved command code ranges other than vendor bit */
        if ((cc & TPM_CC_VENDOR_MASK) == 0u &&
            (cc < TPM_CC_FIRST || cc > 0x000001FFu)) {
            return TBS_E_BAD_PARAMETER;
        }
        if (tag == TPM_ST_SESSIONS && size < TBS_HEADER_SIZE + 4u) {
            return TBS_E_BAD_PARAMETER;
        }
        return TBS_SUCCESS;
    }

    if (tag == TPM_TAG_RQU_COMMAND ||
        tag == TPM_TAG_RQU_AUTH1_COMMAND ||
        tag == TPM_TAG_RQU_AUTH2_COMMAND) {
        if (!allow_12) {
            return TBS_E_BAD_PARAMETER;
        }
        return TBS_SUCCESS;
    }

    return TBS_E_BAD_PARAMETER;
}

WASM_EXPORT TBS_RESULT tbs_validate_response_header(
    const BYTE *buf,
    UINT32 buf_len,
    UINT32 allowed_tpm_mask
) {
    if (buf == NULL || buf_len < TBS_HEADER_SIZE) {
        return TBS_E_BAD_PARAMETER;
    }
    if (buf_len > TBS_MAX_COMMAND_SIZE) {
        return TBS_E_BUFFER_TOO_LARGE;
    }
    UINT16 tag = be16_read(buf + 0u);
    UINT32 size = be32_read(buf + 2u);

    if (size < TBS_HEADER_SIZE || size > TBS_MAX_COMMAND_SIZE || size != buf_len) {
        return TBS_E_BAD_PARAMETER;
    }

    UINT32 allow_12 = (allowed_tpm_mask & TBS_PARAMS2_INCLUDE_TPM12) != 0u;
    UINT32 allow_20 = (allowed_tpm_mask & TBS_PARAMS2_INCLUDE_TPM20) != 0u;
    if (!allow_12 && !allow_20) {
        allow_20 = 1u;
    }

    if (tag == TPM_ST_NO_SESSIONS || tag == TPM_ST_SESSIONS) {
        return allow_20 ? TBS_SUCCESS : TBS_E_BAD_PARAMETER;
    }
    if (tag == TPM_ST_RSP_COMMAND) {
        return (allow_12 || allow_20) ? TBS_SUCCESS : TBS_E_BAD_PARAMETER;
    }
    if (tag == TPM_TAG_RSP_AUTH1_COMMAND || tag == TPM_TAG_RSP_AUTH2_COMMAND) {
        return allow_12 ? TBS_SUCCESS : TBS_E_BAD_PARAMETER;
    }
    return TBS_E_BAD_PARAMETER;
}

/* ---- TPM_RC_* decoder (Part 2, Section 6.6) ---- */

WASM_EXPORT BOOL tbs_rc_is_success(UINT32 rc) {
    return rc == TPM_RC_SUCCESS ? TRUE : FALSE;
}

WASM_EXPORT BOOL tbs_rc_is_fmt1(UINT32 rc) {
    return (rc & RC_FMT1) != 0u ? TRUE : FALSE;
}

WASM_EXPORT BOOL tbs_rc_is_warn(UINT32 rc) {
    return ((rc & RC_FMT1) == 0u && (rc & RC_WARN) == RC_WARN) ? TRUE : FALSE;
}

WASM_EXPORT BOOL tbs_rc_is_ver1(UINT32 rc) {
    return ((rc & RC_FMT1) == 0u && (rc & RC_WARN) == RC_VER1) ? TRUE : FALSE;
}

WASM_EXPORT UINT32 tbs_rc_decode(
    UINT32 rc,
    UINT32 *out_class,
    UINT32 *out_index_kind,
    UINT32 *out_index,
    UINT32 *out_code
) {
    UINT32 cls = TBS_RC_CLASS_TPM12;
    UINT32 kind = TBS_RC_KIND_NONE;
    UINT32 idx = 0u;
    UINT32 code = rc;

    if (rc == TPM_RC_SUCCESS) {
        cls = TBS_RC_CLASS_SUCCESS;
        code = 0u;
    } else if ((rc & RC_FMT1) != 0u) {
        cls = TBS_RC_CLASS_FMT1;
        code = RC_FMT1 | (rc & 0x3Fu);
        idx = (rc >> 8) & 0x07u;
        if ((rc & TPM_RC_P) != 0u) {
            kind = TBS_RC_KIND_PARAM;
        } else if ((rc & TPM_RC_S) != 0u) {
            kind = TBS_RC_KIND_SESSION;
        } else if (idx != 0u) {
            kind = TBS_RC_KIND_HANDLE;
        }
    } else if ((rc & RC_VENDOR_BIT) != 0u) {
        cls = TBS_RC_CLASS_VENDOR;
        code = rc & 0x7Fu;
    } else if ((rc & RC_WARN) == RC_WARN) {
        cls = TBS_RC_CLASS_WARN;
        code = RC_WARN | (rc & 0x7Fu);
    } else if ((rc & RC_VER1) != 0u) {
        cls = TBS_RC_CLASS_VER1;
        code = RC_VER1 | (rc & 0x7Fu);
    } else {
        cls = TBS_RC_CLASS_TPM12;
        code = rc & 0x7Fu;
    }

    if (out_class != NULL) {
        *out_class = cls;
    }
    if (out_index_kind != NULL) {
        *out_index_kind = kind;
    }
    if (out_index != NULL) {
        *out_index = idx;
    }
    if (out_code != NULL) {
        *out_code = code;
    }
    return cls;
}

WASM_EXPORT const char *tbs_rc_name(UINT32 rc) {
    UINT32 base = rc;
    if ((rc & RC_FMT1) != 0u) {
        base = RC_FMT1 | (rc & 0x3Fu);
    }
    switch (base) {
        case TPM_RC_SUCCESS:           return "TPM_RC_SUCCESS";
        case TPM_RC_BAD_TAG:           return "TPM_RC_BAD_TAG";
        case TPM_RC_INITIALIZE:        return "TPM_RC_INITIALIZE";
        case TPM_RC_FAILURE:           return "TPM_RC_FAILURE";
        case TPM_RC_SEQUENCE:          return "TPM_RC_SEQUENCE";
        case TPM_RC_PRIVATE:           return "TPM_RC_PRIVATE";
        case TPM_RC_HMAC:              return "TPM_RC_HMAC";
        case TPM_RC_DISABLED:          return "TPM_RC_DISABLED";
        case TPM_RC_EXCLUSIVE:         return "TPM_RC_EXCLUSIVE";
        case TPM_RC_AUTH_TYPE:         return "TPM_RC_AUTH_TYPE";
        case TPM_RC_AUTH_MISSING:      return "TPM_RC_AUTH_MISSING";
        case TPM_RC_POLICY:            return "TPM_RC_POLICY";
        case TPM_RC_PCR:               return "TPM_RC_PCR";
        case TPM_RC_PCR_CHANGED:       return "TPM_RC_PCR_CHANGED";
        case TPM_RC_UPGRADE:           return "TPM_RC_UPGRADE";
        case TPM_RC_TOO_MANY_CONTEXTS: return "TPM_RC_TOO_MANY_CONTEXTS";
        case TPM_RC_AUTH_UNAVAILABLE:  return "TPM_RC_AUTH_UNAVAILABLE";
        case TPM_RC_REBOOT:            return "TPM_RC_REBOOT";
        case TPM_RC_UNBALANCED:        return "TPM_RC_UNBALANCED";
        case TPM_RC_COMMAND_SIZE:      return "TPM_RC_COMMAND_SIZE";
        case TPM_RC_COMMAND_CODE:      return "TPM_RC_COMMAND_CODE";
        case TPM_RC_AUTHSIZE:          return "TPM_RC_AUTHSIZE";
        case TPM_RC_AUTH_CONTEXT:      return "TPM_RC_AUTH_CONTEXT";
        case TPM_RC_NV_RANGE:          return "TPM_RC_NV_RANGE";
        case TPM_RC_NV_SIZE:           return "TPM_RC_NV_SIZE";
        case TPM_RC_NV_LOCKED:         return "TPM_RC_NV_LOCKED";
        case TPM_RC_NV_AUTHORIZATION:  return "TPM_RC_NV_AUTHORIZATION";
        case TPM_RC_NV_UNINITIALIZED:  return "TPM_RC_NV_UNINITIALIZED";
        case TPM_RC_NV_SPACE:          return "TPM_RC_NV_SPACE";
        case TPM_RC_NV_DEFINED:        return "TPM_RC_NV_DEFINED";
        case TPM_RC_BAD_CONTEXT:       return "TPM_RC_BAD_CONTEXT";
        case TPM_RC_CPHASH:            return "TPM_RC_CPHASH";
        case TPM_RC_PARENT:            return "TPM_RC_PARENT";
        case TPM_RC_NEEDS_TEST:        return "TPM_RC_NEEDS_TEST";
        case TPM_RC_NO_RESULT:         return "TPM_RC_NO_RESULT";
        case TPM_RC_SENSITIVE:         return "TPM_RC_SENSITIVE";
        case TPM_RC_ASYMMETRIC:        return "TPM_RC_ASYMMETRIC";
        case TPM_RC_ATTRIBUTES:        return "TPM_RC_ATTRIBUTES";
        case TPM_RC_HASH:              return "TPM_RC_HASH";
        case TPM_RC_VALUE:             return "TPM_RC_VALUE";
        case TPM_RC_HIERARCHY:         return "TPM_RC_HIERARCHY";
        case TPM_RC_KEY_SIZE:          return "TPM_RC_KEY_SIZE";
        case TPM_RC_MGF:               return "TPM_RC_MGF";
        case TPM_RC_MODE:              return "TPM_RC_MODE";
        case TPM_RC_TYPE:              return "TPM_RC_TYPE";
        case TPM_RC_HANDLE:            return "TPM_RC_HANDLE";
        case TPM_RC_KDF:               return "TPM_RC_KDF";
        case TPM_RC_RANGE:             return "TPM_RC_RANGE";
        case TPM_RC_AUTH_FAIL:         return "TPM_RC_AUTH_FAIL";
        case TPM_RC_NONCE:             return "TPM_RC_NONCE";
        case TPM_RC_PP:                return "TPM_RC_PP";
        case TPM_RC_SCHEME:            return "TPM_RC_SCHEME";
        case TPM_RC_SIZE:              return "TPM_RC_SIZE";
        case TPM_RC_SYMMETRIC:         return "TPM_RC_SYMMETRIC";
        case TPM_RC_TAG:               return "TPM_RC_TAG";
        case TPM_RC_SELECTOR:          return "TPM_RC_SELECTOR";
        case TPM_RC_INSUFFICIENT:      return "TPM_RC_INSUFFICIENT";
        case TPM_RC_SIGNATURE:         return "TPM_RC_SIGNATURE";
        case TPM_RC_KEY:               return "TPM_RC_KEY";
        case TPM_RC_POLICY_FAIL:       return "TPM_RC_POLICY_FAIL";
        case TPM_RC_INTEGRITY:         return "TPM_RC_INTEGRITY";
        case TPM_RC_TICKET:            return "TPM_RC_TICKET";
        case TPM_RC_RESERVED_BITS:     return "TPM_RC_RESERVED_BITS";
        case TPM_RC_BAD_AUTH:          return "TPM_RC_BAD_AUTH";
        case TPM_RC_EXPIRED:           return "TPM_RC_EXPIRED";
        case TPM_RC_POLICY_CC:         return "TPM_RC_POLICY_CC";
        case TPM_RC_BINDING:           return "TPM_RC_BINDING";
        case TPM_RC_CURVE:             return "TPM_RC_CURVE";
        case TPM_RC_ECC_POINT:         return "TPM_RC_ECC_POINT";
        case TPM_RC_CONTEXT_GAP:       return "TPM_RC_CONTEXT_GAP";
        case TPM_RC_OBJECT_MEMORY:     return "TPM_RC_OBJECT_MEMORY";
        case TPM_RC_SESSION_MEMORY:    return "TPM_RC_SESSION_MEMORY";
        case TPM_RC_MEMORY:            return "TPM_RC_MEMORY";
        case TPM_RC_SESSION_HANDLES:   return "TPM_RC_SESSION_HANDLES";
        case TPM_RC_OBJECT_HANDLES:    return "TPM_RC_OBJECT_HANDLES";
        case TPM_RC_LOCALITY:          return "TPM_RC_LOCALITY";
        case TPM_RC_YIELDED:           return "TPM_RC_YIELDED";
        case TPM_RC_CANCELED:          return "TPM_RC_CANCELED";
        case TPM_RC_TESTING:           return "TPM_RC_TESTING";
        case TPM_RC_NV_RATE:           return "TPM_RC_NV_RATE";
        case TPM_RC_LOCKOUT:           return "TPM_RC_LOCKOUT";
        case TPM_RC_RETRY:             return "TPM_RC_RETRY";
        case TPM_RC_NV_UNAVAILABLE:    return "TPM_RC_NV_UNAVAILABLE";
        default:                       return "TPM_RC_UNKNOWN";
    }
}

WASM_EXPORT const char *tbs_cc_name(UINT32 cc) {
    switch (cc) {
        case TPM_CC_NV_UndefineSpaceSpecial: return "TPM_CC_NV_UndefineSpaceSpecial";
        case TPM_CC_EvictControl:            return "TPM_CC_EvictControl";
        case TPM_CC_HierarchyControl:        return "TPM_CC_HierarchyControl";
        case TPM_CC_NV_UndefineSpace:        return "TPM_CC_NV_UndefineSpace";
        case TPM_CC_Clear:                   return "TPM_CC_Clear";
        case TPM_CC_ClearControl:            return "TPM_CC_ClearControl";
        case TPM_CC_ClockSet:                return "TPM_CC_ClockSet";
        case TPM_CC_NV_DefineSpace:          return "TPM_CC_NV_DefineSpace";
        case TPM_CC_PCR_Allocate:            return "TPM_CC_PCR_Allocate";
        case TPM_CC_CreatePrimary:           return "TPM_CC_CreatePrimary";
        case TPM_CC_NV_Write:                return "TPM_CC_NV_Write";
        case TPM_CC_NV_WriteLock:            return "TPM_CC_NV_WriteLock";
        case TPM_CC_SelfTest:                return "TPM_CC_SelfTest";
        case TPM_CC_Startup:                 return "TPM_CC_Startup";
        case TPM_CC_Shutdown:                return "TPM_CC_Shutdown";
        case TPM_CC_NV_Read:                 return "TPM_CC_NV_Read";
        case TPM_CC_NV_ReadLock:             return "TPM_CC_NV_ReadLock";
        case TPM_CC_Create:                  return "TPM_CC_Create";
        case TPM_CC_Load:                    return "TPM_CC_Load";
        case TPM_CC_Quote:                   return "TPM_CC_Quote";
        case TPM_CC_Sign:                    return "TPM_CC_Sign";
        case TPM_CC_ContextLoad:             return "TPM_CC_ContextLoad";
        case TPM_CC_ContextSave:             return "TPM_CC_ContextSave";
        case TPM_CC_FlushContext:            return "TPM_CC_FlushContext";
        case TPM_CC_NV_ReadPublic:           return "TPM_CC_NV_ReadPublic";
        case TPM_CC_ReadPublic:              return "TPM_CC_ReadPublic";
        case TPM_CC_StartAuthSession:        return "TPM_CC_StartAuthSession";
        case TPM_CC_VerifySignature:         return "TPM_CC_VerifySignature";
        case TPM_CC_GetCapability:           return "TPM_CC_GetCapability";
        case TPM_CC_GetRandom:               return "TPM_CC_GetRandom";
        case TPM_CC_Hash:                    return "TPM_CC_Hash";
        case TPM_CC_PCR_Read:                return "TPM_CC_PCR_Read";
        case TPM_CC_PCR_Extend:              return "TPM_CC_PCR_Extend";
        case TPM_CC_Vendor_TCG_Test:         return "TPM_CC_Vendor_TCG_Test";
        default:                             return "TPM_CC_UNKNOWN";
    }
}

WASM_EXPORT const char *tbs_result_name(TBS_RESULT res) {
    switch (res) {
        case TBS_SUCCESS:                    return "TBS_SUCCESS";
        case TBS_E_INTERNAL_ERROR:           return "TBS_E_INTERNAL_ERROR";
        case TBS_E_BAD_PARAMETER:            return "TBS_E_BAD_PARAMETER";
        case TBS_E_INVALID_OUTPUT_POINTER:   return "TBS_E_INVALID_OUTPUT_POINTER";
        case TBS_E_INVALID_CONTEXT:          return "TBS_E_INVALID_CONTEXT";
        case TBS_E_INSUFFICIENT_BUFFER:      return "TBS_E_INSUFFICIENT_BUFFER";
        case TBS_E_IOERROR:                  return "TBS_E_IOERROR";
        case TBS_E_INVALID_CONTEXT_PARAM:    return "TBS_E_INVALID_CONTEXT_PARAM";
        case TBS_E_SERVICE_NOT_RUNNING:      return "TBS_E_SERVICE_NOT_RUNNING";
        case TBS_E_TOO_MANY_TBS_CONTEXTS:    return "TBS_E_TOO_MANY_TBS_CONTEXTS";
        case TBS_E_TOO_MANY_RESOURCES:       return "TBS_E_TOO_MANY_RESOURCES";
        case TBS_E_SERVICE_START_PENDING:    return "TBS_E_SERVICE_START_PENDING";
        case TBS_E_PPI_NOT_SUPPORTED:        return "TBS_E_PPI_NOT_SUPPORTED";
        case TBS_E_COMMAND_CANCELED:         return "TBS_E_COMMAND_CANCELED";
        case TBS_E_BUFFER_TOO_LARGE:         return "TBS_E_BUFFER_TOO_LARGE";
        case TBS_E_TPM_NOT_FOUND:            return "TBS_E_TPM_NOT_FOUND";
        case TBS_E_SERVICE_DISABLED:         return "TBS_E_SERVICE_DISABLED";
        case TBS_E_NO_EVENT_LOG:             return "TBS_E_NO_EVENT_LOG";
        case TBS_E_ACCESS_DENIED:            return "TBS_E_ACCESS_DENIED";
        case TBS_E_PROVISIONING_NOT_ALLOWED: return "TBS_E_PROVISIONING_NOT_ALLOWED";
        case TBS_E_PPI_FUNCTION_UNSUPPORTED: return "TBS_E_PPI_FUNCTION_UNSUPPORTED";
        case TBS_E_OWNERAUTH_NOT_FOUND:      return "TBS_E_OWNERAUTH_NOT_FOUND";
        case TBS_E_PROVISIONING_INCOMPLETE:  return "TBS_E_PROVISIONING_INCOMPLETE";
        default:                             return "TBS_E_UNKNOWN";
    }
}

/* ---- PCR selection bitmap helpers ---- */

WASM_EXPORT TBS_RESULT tbs_pcr_select_set(BYTE *bitmap, UINT32 bitmap_len, BYTE pcr_index) {
    if (bitmap == NULL) {
        return TBS_E_INVALID_OUTPUT_POINTER;
    }
    if (pcr_index >= TPM_PCR_COUNT_MAX) {
        return TBS_E_BAD_PARAMETER;
    }
    UINT32 byte_idx = (UINT32)(pcr_index >> 3);
    if (byte_idx >= bitmap_len) {
        return TBS_E_INSUFFICIENT_BUFFER;
    }
    bitmap[byte_idx] = (BYTE)(bitmap[byte_idx] | (BYTE)(1u << (pcr_index & 7u)));
    return TBS_SUCCESS;
}

WASM_EXPORT BOOL tbs_pcr_select_test(const BYTE *bitmap, UINT32 bitmap_len, BYTE pcr_index) {
    if (bitmap == NULL || pcr_index >= TPM_PCR_COUNT_MAX) {
        return FALSE;
    }
    UINT32 byte_idx = (UINT32)(pcr_index >> 3);
    if (byte_idx >= bitmap_len) {
        return FALSE;
    }
    return ((bitmap[byte_idx] >> (pcr_index & 7u)) & 1u) != 0u ? TRUE : FALSE;
}

WASM_EXPORT UINT32 tbs_pcr_select_count(const BYTE *bitmap, UINT32 bitmap_len) {
    if (bitmap == NULL) {
        return 0u;
    }
    UINT32 total = 0u;
    for (UINT32 i = 0u; i < bitmap_len; i++) {
        BYTE b = bitmap[i];
        while (b != 0u) {
            total += (UINT32)(b & 1u);
            b = (BYTE)(b >> 1);
        }
    }
    return total;
}

/* ---- TPM 2.0 password auth session command area framing ---- */

WASM_EXPORT UINT32 tbs_pack_pw_session(
    BYTE *out,
    UINT32 out_cap,
    BYTE session_attrs,
    const BYTE *auth,
    UINT16 auth_len
) {
    /*
     * Layout:
     *   UINT32 authorizationSize
     *   UINT32 sessionHandle (TPM_RS_PW = 0x40000009)
     *   UINT16 nonce.size (0)
     *   BYTE   sessionAttributes
     *   UINT16 hmac.size (auth_len)
     *   BYTE   hmac.buffer[auth_len]
     */
    UINT32 area_size = 4u + 2u + 1u + 2u + (UINT32)auth_len;
    UINT32 total = 4u + area_size;
    if (out == NULL || out_cap < total || (auth_len > 0u && auth == NULL)) {
        return 0u;
    }
    be32_write(out + 0u, area_size);
    be32_write(out + 4u, TPM_RS_PW);
    be16_write(out + 8u, 0u);
    out[10u] = session_attrs;
    be16_write(out + 11u, auth_len);
    if (auth_len > 0u) {
        mem_copy(out + 13u, auth, (UINT32)auth_len);
    }
    return total;
}

WASM_EXPORT TBS_RESULT tbs_parse_pw_session(
    const BYTE *buf,
    UINT32 buf_len,
    UINT32 *out_handle,
    UINT16 *out_nonce_len,
    BYTE *out_attrs,
    UINT16 *out_auth_len,
    UINT32 *out_consumed
) {
    if (buf == NULL || buf_len < 13u) {
        return TBS_E_BAD_PARAMETER;
    }
    UINT32 area_size = be32_read(buf + 0u);
    if (area_size < 9u || area_size > buf_len - 4u) {
        return TBS_E_BAD_PARAMETER;
    }
    UINT32 handle = be32_read(buf + 4u);
    UINT16 nonce_len = be16_read(buf + 8u);
    if (4u + 2u + (UINT32)nonce_len + 1u + 2u > area_size) {
        return TBS_E_BAD_PARAMETER;
    }
    UINT32 off = 10u + (UINT32)nonce_len;
    BYTE attrs = buf[off];
    UINT16 auth_len = be16_read(buf + off + 1u);
    if (4u + 2u + (UINT32)nonce_len + 1u + 2u + (UINT32)auth_len != area_size) {
        return TBS_E_BAD_PARAMETER;
    }

    if (out_handle != NULL) {
        *out_handle = handle;
    }
    if (out_nonce_len != NULL) {
        *out_nonce_len = nonce_len;
    }
    if (out_attrs != NULL) {
        *out_attrs = attrs;
    }
    if (out_auth_len != NULL) {
        *out_auth_len = auth_len;
    }
    if (out_consumed != NULL) {
        *out_consumed = 4u + area_size;
    }
    return TBS_SUCCESS;
}

/* ---- TPM 2.0 command builders (return bytes written, 0 on error) ---- */

WASM_EXPORT UINT32 tbs_build_tpm2_startup(BYTE *out, UINT32 out_cap, UINT16 startup_type) {
    const UINT32 total = 12u;
    if (out == NULL || out_cap < total) {
        return 0u;
    }
    if (startup_type != TPM_SU_CLEAR && startup_type != TPM_SU_STATE) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_CC_Startup) != TBS_SUCCESS) {
        return 0u;
    }
    be16_write(out + 10u, startup_type);
    return total;
}

WASM_EXPORT UINT32 tbs_build_tpm2_shutdown(BYTE *out, UINT32 out_cap, UINT16 shutdown_type) {
    const UINT32 total = 12u;
    if (out == NULL || out_cap < total) {
        return 0u;
    }
    if (shutdown_type != TPM_SU_CLEAR && shutdown_type != TPM_SU_STATE) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_CC_Shutdown) != TBS_SUCCESS) {
        return 0u;
    }
    be16_write(out + 10u, shutdown_type);
    return total;
}

WASM_EXPORT UINT32 tbs_build_tpm2_selftest(BYTE *out, UINT32 out_cap, BYTE full_test) {
    const UINT32 total = 11u;
    if (out == NULL || out_cap < total) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_CC_SelfTest) != TBS_SUCCESS) {
        return 0u;
    }
    out[10u] = full_test != 0u ? 1u : 0u;
    return total;
}

WASM_EXPORT UINT32 tbs_build_tpm2_get_random(BYTE *out, UINT32 out_cap, UINT16 bytes_requested) {
    const UINT32 total = 12u;
    if (out == NULL || out_cap < total || bytes_requested == 0u) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_CC_GetRandom) != TBS_SUCCESS) {
        return 0u;
    }
    be16_write(out + 10u, bytes_requested);
    return total;
}

WASM_EXPORT UINT32 tbs_build_tpm2_get_capability(
    BYTE *out,
    UINT32 out_cap,
    UINT32 capability,
    UINT32 property,
    UINT32 property_count
) {
    const UINT32 total = 22u;
    if (out == NULL || out_cap < total) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_CC_GetCapability) != TBS_SUCCESS) {
        return 0u;
    }
    be32_write(out + 10u, capability);
    be32_write(out + 14u, property);
    be32_write(out + 18u, property_count);
    return total;
}

WASM_EXPORT UINT32 tbs_build_tpm2_pcr_read(
    BYTE *out,
    UINT32 out_cap,
    UINT16 hash_alg,
    BYTE size_of_select,
    const BYTE *pcr_select
) {
    if (out == NULL || pcr_select == NULL ||
        size_of_select < TPM_PCR_SELECT_MIN || size_of_select > TPM_PCR_SELECT_MAX) {
        return 0u;
    }
    UINT32 total = TBS_HEADER_SIZE + 4u + 2u + 1u + (UINT32)size_of_select;
    if (out_cap < total) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_CC_PCR_Read) != TBS_SUCCESS) {
        return 0u;
    }
    be32_write(out + 10u, 1u); /* TPML_PCR_SELECTION.count = 1 */
    be16_write(out + 14u, hash_alg);
    out[16u] = size_of_select;
    mem_copy(out + 17u, pcr_select, (UINT32)size_of_select);
    return total;
}

WASM_EXPORT UINT32 tbs_build_tpm2_flush_context(BYTE *out, UINT32 out_cap, UINT32 flush_handle) {
    const UINT32 total = 14u;
    if (out == NULL || out_cap < total) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_CC_FlushContext) != TBS_SUCCESS) {
        return 0u;
    }
    be32_write(out + 10u, flush_handle);
    return total;
}

/* ---- TPM 1.2 command builders (return bytes written, 0 on error) ---- */

WASM_EXPORT UINT32 tbs_build_tpm12_startup(BYTE *out, UINT32 out_cap, UINT16 startup_type) {
    const UINT32 total = 12u;
    if (out == NULL || out_cap < total) {
        return 0u;
    }
    if (startup_type != TPM_ST_CLEAR_12 &&
        startup_type != TPM_ST_STATE_12 &&
        startup_type != TPM_ST_DEACTIVATED_12) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_TAG_RQU_COMMAND, total, TPM_ORD_Startup) != TBS_SUCCESS) {
        return 0u;
    }
    be16_write(out + 10u, startup_type);
    return total;
}

WASM_EXPORT UINT32 tbs_build_tpm12_selftest_full(BYTE *out, UINT32 out_cap) {
    const UINT32 total = 10u;
    if (out == NULL || out_cap < total) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_TAG_RQU_COMMAND, total, TPM_ORD_SelfTestFull) != TBS_SUCCESS) {
        return 0u;
    }
    return total;
}

WASM_EXPORT UINT32 tbs_build_tpm12_get_random(BYTE *out, UINT32 out_cap, UINT32 bytes_requested) {
    const UINT32 total = 14u;
    if (out == NULL || out_cap < total || bytes_requested == 0u) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_TAG_RQU_COMMAND, total, TPM_ORD_GetRandom) != TBS_SUCCESS) {
        return 0u;
    }
    be32_write(out + 10u, bytes_requested);
    return total;
}

WASM_EXPORT UINT32 tbs_build_tpm12_get_capability(
    BYTE *out,
    UINT32 out_cap,
    UINT32 cap_area,
    UINT32 sub_cap_size,
    const BYTE *sub_cap
) {
    if (out == NULL || (sub_cap_size > 0u && sub_cap == NULL)) {
        return 0u;
    }
    if (sub_cap_size > TBS_MAX_COMMAND_SIZE - 18u) {
        return 0u;
    }
    UINT32 total = 18u + sub_cap_size;
    if (out_cap < total) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_TAG_RQU_COMMAND, total, TPM_ORD_GetCapability) != TBS_SUCCESS) {
        return 0u;
    }
    be32_write(out + 10u, cap_area);
    be32_write(out + 14u, sub_cap_size);
    if (sub_cap_size > 0u) {
        mem_copy(out + 18u, sub_cap, sub_cap_size);
    }
    return total;
}

WASM_EXPORT UINT32 tbs_build_tpm12_pcr_read(BYTE *out, UINT32 out_cap, UINT32 pcr_index) {
    const UINT32 total = 14u;
    if (out == NULL || out_cap < total || pcr_index >= TPM_PCR_COUNT_MAX) {
        return 0u;
    }
    if (tbs_pack_header(out, out_cap, TPM_TAG_RQU_COMMAND, total, TPM_ORD_PCRRead) != TBS_SUCCESS) {
        return 0u;
    }
    be32_write(out + 10u, pcr_index);
    return total;
}

/* ---- Windows TBS SDK exports (tbs.h) ---- */

WASM_EXPORT TBS_RESULT Tbsi_Context_Create(
    const TBS_CONTEXT_PARAMS *pContextParams,
    TBS_HCONTEXT *phContext
) {
    if (pContextParams == NULL) {
        return TBS_E_BAD_PARAMETER;
    }
    if (phContext == NULL) {
        return TBS_E_INVALID_OUTPUT_POINTER;
    }

    UINT32 version = pContextParams->version;
    UINT32 flags = 0u;

    if (version == TBS_CONTEXT_VERSION_ONE) {
        flags = TBS_PARAMS2_INCLUDE_TPM12;
    } else if (version == TBS_CONTEXT_VERSION_TWO) {
        const TBS_CONTEXT_PARAMS2 *p2 = (const TBS_CONTEXT_PARAMS2 *)pContextParams;
        flags = p2->asUINT32;
        if ((flags & ~TBS_PARAMS2_VALID_MASK) != 0u) {
            return TBS_E_INVALID_CONTEXT_PARAM;
        }
        /* At least one TPM version flag must be requested. */
        if ((flags & (TBS_PARAMS2_INCLUDE_TPM12 | TBS_PARAMS2_INCLUDE_TPM20)) == 0u) {
            return TBS_E_INVALID_CONTEXT_PARAM;
        }
    } else {
        return TBS_E_INVALID_CONTEXT_PARAM;
    }

    for (UINT32 i = 0u; i < TBS_MAX_CONTEXTS; i++) {
        if (!g_contexts[i].in_use) {
            UINT32 gen = g_next_gen++;
            if (g_next_gen == 0u || g_next_gen > 0xFFFFu) {
                g_next_gen = 1u;
            }
            UINT32 handle = TBS_HANDLE_MAGIC_BASE + (gen << 4) + i;
            g_contexts[i].in_use = 1u;
            g_contexts[i].generation = gen;
            g_contexts[i].handle = handle;
            g_contexts[i].version = version;
            g_contexts[i].flags = flags;
            g_contexts[i].canceled = 0u;
            g_contexts[i].cancel_count = 0u;
            g_contexts[i].submit_count = 0u;
            *phContext = handle;
            return TBS_SUCCESS;
        }
    }

    return TBS_E_TOO_MANY_TBS_CONTEXTS;
}

WASM_EXPORT TBS_RESULT Tbsip_Context_Close(TBS_HCONTEXT hContext) {
    TbsContextSlot *slot = find_context(hContext);
    if (slot == NULL) {
        return TBS_E_INVALID_CONTEXT;
    }
    mem_zero(slot, (UINT32)sizeof(*slot));
    return TBS_SUCCESS;
}

WASM_EXPORT TBS_RESULT Tbsi_GetDeviceInfo(UINT32 Size, TPM_DEVICE_INFO *Info) {
    if (Info == NULL) {
        return TBS_E_INVALID_OUTPUT_POINTER;
    }
    if (Size < (UINT32)sizeof(TPM_DEVICE_INFO)) {
        return TBS_E_BAD_PARAMETER;
    }
    if (g_device_info.tpmVersion == TPM_VERSION_UNKNOWN) {
        return TBS_E_TPM_NOT_FOUND;
    }
    mem_copy(Info, &g_device_info, (UINT32)sizeof(TPM_DEVICE_INFO));
    return TBS_SUCCESS;
}

WASM_EXPORT TBS_RESULT Tbsip_Cancel_Commands(TBS_HCONTEXT hContext) {
    TbsContextSlot *slot = find_context(hContext);
    if (slot == NULL) {
        return TBS_E_INVALID_CONTEXT;
    }
    slot->canceled = 1u;
    slot->cancel_count++;
    return TBS_SUCCESS;
}

WASM_EXPORT TBS_RESULT Tbsip_Submit_Command(
    TBS_HCONTEXT hContext,
    TBS_COMMAND_LOCALITY Locality,
    TBS_COMMAND_PRIORITY Priority,
    const BYTE *pabCommand,
    UINT32 cbCommand,
    BYTE *pabResult,
    UINT32 *pcbResult
) {
    TbsContextSlot *slot = find_context(hContext);
    if (slot == NULL) {
        return TBS_E_INVALID_CONTEXT;
    }
    if (!tbs_is_valid_locality(Locality)) {
        return TBS_E_BAD_PARAMETER;
    }
    if (!tbs_is_valid_priority(Priority)) {
        return TBS_E_BAD_PARAMETER;
    }
    if (pabCommand == NULL) {
        return TBS_E_BAD_PARAMETER;
    }
    if (pcbResult == NULL) {
        return TBS_E_INVALID_OUTPUT_POINTER;
    }
    if (cbCommand > TBS_MAX_COMMAND_SIZE) {
        return TBS_E_BUFFER_TOO_LARGE;
    }
    if (cbCommand < TBS_HEADER_SIZE) {
        return TBS_E_BAD_PARAMETER;
    }

    TBS_RESULT hdr_res = tbs_validate_command_header(pabCommand, cbCommand, slot->flags);
    if (hdr_res != TBS_SUCCESS) {
        return hdr_res;
    }

    if (pabResult == NULL && *pcbResult > 0u) {
        return TBS_E_INVALID_OUTPUT_POINTER;
    }
    if (*pcbResult < TBS_HEADER_SIZE) {
        *pcbResult = TBS_HEADER_SIZE;
        return TBS_E_INSUFFICIENT_BUFFER;
    }

    if (slot->canceled) {
        slot->canceled = 0u;
        return TBS_E_COMMAND_CANCELED;
    }

    slot->submit_count++;

    /* No real TPM device backend is attached in standalone wasm32 mode. */
    *pcbResult = 0u;
    return TBS_E_TPM_NOT_FOUND;
}

WASM_EXPORT TBS_RESULT Tbsi_Get_TCG_Log(
    TBS_HCONTEXT hContext,
    BYTE *pOutputBuf,
    UINT32 *pOutputBufLen
) {
    TbsContextSlot *slot = find_context(hContext);
    if (slot == NULL) {
        return TBS_E_INVALID_CONTEXT;
    }
    if (pOutputBufLen == NULL) {
        return TBS_E_INVALID_OUTPUT_POINTER;
    }
    if (pOutputBuf == NULL && *pOutputBufLen > 0u) {
        return TBS_E_INVALID_OUTPUT_POINTER;
    }
    *pOutputBufLen = 0u;
    return TBS_E_NO_EVENT_LOG;
}
