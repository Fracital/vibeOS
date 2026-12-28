/*
 * Standalone freestanding wasm32 TCG TPM 2.0 wire-format command/response codec.
 *
 * Specifications & origins:
 *   - TCG TPM 2.0 Library Specification, Revision 01.59 / 01.83:
 *       Part 2: Structures (TPM_ST, TPM_CC, TPM_RC, TPM_ALG_ID, TPM_CAP,
 *               TPM_RH, TPM_SU, TPM2B_*, TPMS_PCR_SELECTION,
 *               TPML_PCR_SELECTION, TPML_DIGEST, TPMT_TK_HASHCHECK,
 *               TPML_TAGGED_TPM_PROPERTY).
 *       Part 3: Commands (Startup 0x144, SelfTest 0x143, GetRandom 0x17B,
 *               GetCapability 0x17A, PCR_Read 0x17E, Hash 0x17D,
 *               Clear 0x126, Shutdown 0x145).
 *   - Backs Windows TBS (tbs.dll) / Win11 TPM 2.0 attestation packet framing.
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

/* Error codes returned by encode/decode functions (negative values). */
#define TPM2_WIRE_OK            0
#define TPM2_WIRE_ERR_ARG      (-1)
#define TPM2_WIRE_ERR_SHORT    (-2)
#define TPM2_WIRE_ERR_OVERFLOW (-3)
#define TPM2_WIRE_ERR_TAG      (-4)
#define TPM2_WIRE_ERR_SIZE     (-5)
#define TPM2_WIRE_ERR_CODE     (-6)
#define TPM2_WIRE_ERR_COUNT    (-7)
#define TPM2_WIRE_ERR_RANGE    (-8)

/* Header layout */
#define TPM2_HEADER_SIZE       10u
#define TPM2_MAX_PCR_SELECT    4u
#define TPM2_DEFAULT_PCR_BYTES 3u
#define TPM2_MAX_PCR_BANKS     16u
#define TPM2_MAX_DIGEST_SIZE   64u
#define TPM2_MAX_BUFFER_SIZE   1024u

/* TPM_ST (Structure Tags) */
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

/* TPM_SU (Startup/Shutdown types) */
#define TPM_SU_CLEAR 0x0000u
#define TPM_SU_STATE 0x0001u

/* TPM_ALG_ID (common hash and crypto algorithms) */
#define TPM_ALG_ERROR   0x0000u
#define TPM_ALG_RSA     0x0001u
#define TPM_ALG_TDES    0x0003u
#define TPM_ALG_SHA1    0x0004u
#define TPM_ALG_HMAC    0x0005u
#define TPM_ALG_AES     0x0006u
#define TPM_ALG_MGF1    0x0007u
#define TPM_ALG_KEYEDHASH 0x0008u
#define TPM_ALG_XOR     0x000Au
#define TPM_ALG_SHA256  0x000Bu
#define TPM_ALG_SHA384  0x000Cu
#define TPM_ALG_SHA512  0x000Du
#define TPM_ALG_NULL    0x0010u
#define TPM_ALG_SM3_256 0x0012u
#define TPM_ALG_SM4     0x0013u
#define TPM_ALG_RSASSA  0x0014u
#define TPM_ALG_RSAES   0x0015u
#define TPM_ALG_RSAPSS  0x0016u
#define TPM_ALG_OAEP    0x0017u
#define TPM_ALG_ECDSA   0x0018u
#define TPM_ALG_ECDH    0x0019u
#define TPM_ALG_ECDAA   0x001Au
#define TPM_ALG_SM2     0x001Bu
#define TPM_ALG_ECSCHNORR 0x001Cu
#define TPM_ALG_ECMQV   0x001Du
#define TPM_ALG_KDF1_SP800_56A 0x0020u
#define TPM_ALG_KDF2    0x0021u
#define TPM_ALG_KDF1_SP800_108 0x0022u
#define TPM_ALG_ECC     0x0023u
#define TPM_ALG_SYMCIPHER 0x0025u
#define TPM_ALG_CAMELLIA 0x0026u
#define TPM_ALG_SHA3_256 0x0027u
#define TPM_ALG_SHA3_384 0x0028u
#define TPM_ALG_SHA3_512 0x0029u
#define TPM_ALG_CTR     0x0040u
#define TPM_ALG_OFB     0x0041u
#define TPM_ALG_CBC     0x0042u
#define TPM_ALG_CFB     0x0043u
#define TPM_ALG_ECB     0x0044u

/* TPM_CAP (Capability groups) */
#define TPM_CAP_ALGS            0x00000000u
#define TPM_CAP_HANDLES         0x00000001u
#define TPM_CAP_COMMANDS        0x00000002u
#define TPM_CAP_PP_COMMANDS     0x00000003u
#define TPM_CAP_AUDIT_COMMANDS  0x00000004u
#define TPM_CAP_PCRS            0x00000005u
#define TPM_CAP_TPM_PROPERTIES  0x00000006u
#define TPM_CAP_PCR_PROPERTIES  0x00000007u
#define TPM_CAP_ECC_CURVES      0x00000008u
#define TPM_CAP_AUTH_POLICIES   0x00000009u
#define TPM_CAP_VENDOR_PROPERTY 0x00000100u

/* TPM_RH (Permanent Handles) */
#define TPM_RH_OWNER       0x40000001u
#define TPM_RH_REVOKE      0x40000002u
#define TPM_RH_TRANSPORT   0x40000003u
#define TPM_RH_OPERATOR    0x40000004u
#define TPM_RH_ADMIN       0x40000005u
#define TPM_RH_EK          0x40000006u
#define TPM_RH_NULL        0x40000007u
#define TPM_RH_UNASSIGNED  0x40000008u
#define TPM_RS_PW          0x40000009u
#define TPM_RH_LOCKOUT     0x4000000Au
#define TPM_RH_ENDORSEMENT 0x4000000Bu
#define TPM_RH_PLATFORM    0x4000000Cu
#define TPM_RH_PLATFORM_NV 0x4000000Du
#define TPM_RH_FW_OWNER    0x40000140u

/* TPM_CC (Command Codes) */
#define TPM_CC_NV_UndefineSpaceSpecial 0x0000011Fu
#define TPM_CC_EvictControl            0x00000120u
#define TPM_CC_HierarchyControl        0x00000121u
#define TPM_CC_NV_UndefineSpace        0x00000122u
#define TPM_CC_ChangeEPS               0x00000124u
#define TPM_CC_ChangePPS               0x00000125u
#define TPM_CC_Clear                   0x00000126u
#define TPM_CC_ClearControl            0x00000127u
#define TPM_CC_ClockSet                0x00000128u
#define TPM_CC_HierarchyChangeAuth     0x00000129u
#define TPM_CC_NV_DefineSpace          0x0000012Au
#define TPM_CC_PCR_Allocate            0x0000012Bu
#define TPM_CC_PCR_SetAuthPolicy       0x0000012Cu
#define TPM_CC_PP_Commands             0x0000012Du
#define TPM_CC_SetPrimaryPolicy        0x0000012Eu
#define TPM_CC_DictionaryAttackLockReset 0x00000139u
#define TPM_CC_DictionaryAttackParameters 0x0000013Au
#define TPM_CC_NV_ChangeAuth           0x0000013Bu
#define TPM_CC_PCR_Event               0x0000013Cu
#define TPM_CC_PCR_Reset               0x0000013Du
#define TPM_CC_SequenceComplete        0x0000013Eu
#define TPM_CC_SetAlgorithmSet         0x0000013Fu
#define TPM_CC_SetCommandCodeAuditStatus 0x00000140u
#define TPM_CC_IncrementalSelfTest     0x00000142u
#define TPM_CC_SelfTest                0x00000143u
#define TPM_CC_Startup                 0x00000144u
#define TPM_CC_Shutdown                0x00000145u
#define TPM_CC_StirRandom              0x00000146u
#define TPM_CC_ActivateCredential      0x00000147u
#define TPM_CC_Certify                 0x00000148u
#define TPM_CC_CertifyCreation         0x0000014Au
#define TPM_CC_CreatePrimary           0x00000131u
#define TPM_CC_NV_Write                0x00000137u
#define TPM_CC_NV_WriteLock            0x00000138u
#define TPM_CC_NV_Read                 0x0000014Eu
#define TPM_CC_NV_ReadLock             0x0000014Fu
#define TPM_CC_Create                  0x00000153u
#define TPM_CC_Load                    0x00000157u
#define TPM_CC_Quote                   0x00000158u
#define TPM_CC_Unseal                  0x0000015Eu
#define TPM_CC_HMAC                    0x00000155u
#define TPM_CC_Sign                    0x0000015Du
#define TPM_CC_NV_ReadPublic           0x00000169u
#define TPM_CC_ContextSave             0x00000162u
#define TPM_CC_ContextLoad             0x00000161u
#define TPM_CC_FlushContext            0x00000165u
#define TPM_CC_LoadExternal            0x00000167u
#define TPM_CC_MakeCredential          0x00000168u
#define TPM_CC_ReadPublic              0x00000173u
#define TPM_CC_StartAuthSession        0x00000176u
#define TPM_CC_VerifySignature         0x00000177u
#define TPM_CC_GetCapability           0x0000017Au
#define TPM_CC_GetRandom               0x0000017Bu
#define TPM_CC_GetTestResult           0x0000017Cu
#define TPM_CC_Hash                    0x0000017Du
#define TPM_CC_PCR_Read                0x0000017Eu
#define TPM_CC_PolicyPCR               0x0000017Fu
#define TPM_CC_ReadClock               0x00000181u
#define TPM_CC_PCR_Extend              0x00000182u
#define TPM_CC_PolicyGetDigest         0x00000189u
#define TPM_CC_TestParms               0x0000018Au
#define TPM_CC_NV_Increment            0x00000134u
#define TPM_CC_NV_SetBits              0x00000135u
#define TPM_CC_Duplicate               0x0000014Bu
#define TPM_CC_GetTime                 0x0000014Cu
#define TPM_CC_Import                  0x00000156u
#define TPM_CC_EncryptDecrypt          0x00000164u
#define TPM_CC_HashSequenceStart       0x00000186u
#define TPM_CC_SequenceUpdate          0x0000015Cu
#define TPM_CC_EventSequenceComplete   0x00000185u
#define TPM_CC_PolicySecret            0x00000151u
#define TPM_CC_PolicySigned            0x00000160u
#define TPM_CC_PolicyCommandCode       0x0000016Cu
#define TPM_CC_PolicyOR                0x00000171u
#define TPM_CC_PolicyAuthValue         0x0000016Bu
#define TPM_CC_PolicyPassword          0x0000018Cu

/* TPM_RC (Response Codes) */
#define TPM_RC_SUCCESS           0x00000000u
#define TPM_RC_BAD_TAG           0x0000001Eu
#define TPM_RC_VER1              0x00000100u
#define TPM_RC_INITIALIZE        (TPM_RC_VER1 + 0x000u)
#define TPM_RC_FAILURE           (TPM_RC_VER1 + 0x001u)
#define TPM_RC_SEQUENCE          (TPM_RC_VER1 + 0x003u)
#define TPM_RC_PRIVATE           (TPM_RC_VER1 + 0x00Bu)
#define TPM_RC_HMAC              (TPM_RC_VER1 + 0x019u)
#define TPM_RC_DISABLED          (TPM_RC_VER1 + 0x020u)
#define TPM_RC_EXCLUSIVE         (TPM_RC_VER1 + 0x021u)
#define TPM_RC_AUTH_TYPE         (TPM_RC_VER1 + 0x024u)
#define TPM_RC_AUTH_MISSING      (TPM_RC_VER1 + 0x025u)
#define TPM_RC_POLICY            (TPM_RC_VER1 + 0x026u)
#define TPM_RC_PCR               (TPM_RC_VER1 + 0x027u)
#define TPM_RC_PCR_CHANGED       (TPM_RC_VER1 + 0x028u)
#define TPM_RC_UPGRADE           (TPM_RC_VER1 + 0x02Du)
#define TPM_RC_TOO_MANY_CONTEXTS (TPM_RC_VER1 + 0x02Eu)
#define TPM_RC_AUTH_UNAVAILABLE  (TPM_RC_VER1 + 0x02Fu)
#define TPM_RC_REBOOT            (TPM_RC_VER1 + 0x030u)
#define TPM_RC_UNBALANCED        (TPM_RC_VER1 + 0x031u)
#define TPM_RC_COMMAND_SIZE      (TPM_RC_VER1 + 0x042u)
#define TPM_RC_COMMAND_CODE      (TPM_RC_VER1 + 0x043u)
#define TPM_RC_AUTHSIZE          (TPM_RC_VER1 + 0x044u)
#define TPM_RC_AUTH_CONTEXT      (TPM_RC_VER1 + 0x045u)
#define TPM_RC_NV_RANGE          (TPM_RC_VER1 + 0x046u)
#define TPM_RC_NV_SIZE           (TPM_RC_VER1 + 0x047u)
#define TPM_RC_NV_LOCKED         (TPM_RC_VER1 + 0x048u)
#define TPM_RC_NV_AUTHORIZATION  (TPM_RC_VER1 + 0x049u)
#define TPM_RC_NV_UNINITIALIZED  (TPM_RC_VER1 + 0x04Au)
#define TPM_RC_NV_SPACE          (TPM_RC_VER1 + 0x04Bu)
#define TPM_RC_NV_DEFINED        (TPM_RC_VER1 + 0x04Cu)
#define TPM_RC_BAD_CONTEXT       (TPM_RC_VER1 + 0x050u)
#define TPM_RC_CPHASH            (TPM_RC_VER1 + 0x051u)
#define TPM_RC_PARENT            (TPM_RC_VER1 + 0x052u)
#define TPM_RC_NEEDS_TEST        (TPM_RC_VER1 + 0x053u)
#define TPM_RC_NO_RESULT         (TPM_RC_VER1 + 0x054u)
#define TPM_RC_SENSITIVE         (TPM_RC_VER1 + 0x055u)

/* Format-1 base codes (bit 7 = 0x80 set) */
#define TPM_RC_FMT1              0x00000080u
#define TPM_RC_ASYMMETRIC        (TPM_RC_FMT1 + 0x001u)
#define TPM_RC_ATTRIBUTES        (TPM_RC_FMT1 + 0x002u)
#define TPM_RC_HASH              (TPM_RC_FMT1 + 0x003u)
#define TPM_RC_VALUE             (TPM_RC_FMT1 + 0x004u)
#define TPM_RC_HIERARCHY         (TPM_RC_FMT1 + 0x005u)
#define TPM_RC_KEY_SIZE          (TPM_RC_FMT1 + 0x007u)
#define TPM_RC_MGF               (TPM_RC_FMT1 + 0x008u)
#define TPM_RC_MODE              (TPM_RC_FMT1 + 0x009u)
#define TPM_RC_TYPE              (TPM_RC_FMT1 + 0x00Au)
#define TPM_RC_HANDLE            (TPM_RC_FMT1 + 0x00Bu)
#define TPM_RC_KDF               (TPM_RC_FMT1 + 0x00Cu)
#define TPM_RC_RANGE             (TPM_RC_FMT1 + 0x00Du)
#define TPM_RC_AUTH_FAIL         (TPM_RC_FMT1 + 0x00Eu)
#define TPM_RC_NONCE             (TPM_RC_FMT1 + 0x00Fu)
#define TPM_RC_PP                (TPM_RC_FMT1 + 0x010u)
#define TPM_RC_SCHEME            (TPM_RC_FMT1 + 0x012u)
#define TPM_RC_SIZE              (TPM_RC_FMT1 + 0x015u)
#define TPM_RC_SYMMETRIC         (TPM_RC_FMT1 + 0x016u)
#define TPM_RC_TAG               (TPM_RC_FMT1 + 0x017u)
#define TPM_RC_SELECTOR          (TPM_RC_FMT1 + 0x018u)
#define TPM_RC_INSUFFICIENT      (TPM_RC_FMT1 + 0x01Au)
#define TPM_RC_SIGNATURE         (TPM_RC_FMT1 + 0x01Bu)
#define TPM_RC_KEY               (TPM_RC_FMT1 + 0x01Cu)
#define TPM_RC_POLICY_FAIL       (TPM_RC_FMT1 + 0x01Du)
#define TPM_RC_INTEGRITY         (TPM_RC_FMT1 + 0x01Fu)
#define TPM_RC_TICKET            (TPM_RC_FMT1 + 0x020u)
#define TPM_RC_RESERVED_BITS     (TPM_RC_FMT1 + 0x021u)
#define TPM_RC_BAD_AUTH          (TPM_RC_FMT1 + 0x022u)
#define TPM_RC_EXPIRED           (TPM_RC_FMT1 + 0x023u)
#define TPM_RC_POLICY_CC         (TPM_RC_FMT1 + 0x024u)
#define TPM_RC_BINDING           (TPM_RC_FMT1 + 0x025u)
#define TPM_RC_CURVE             (TPM_RC_FMT1 + 0x026u)
#define TPM_RC_ECC_POINT         (TPM_RC_FMT1 + 0x027u)

/* Warning codes (0x900 base) */
#define TPM_RC_WARN              0x00000900u
#define TPM_RC_CONTEXT_GAP       (TPM_RC_WARN + 0x001u)
#define TPM_RC_OBJECT_MEMORY     (TPM_RC_WARN + 0x002u)
#define TPM_RC_SESSION_MEMORY    (TPM_RC_WARN + 0x003u)
#define TPM_RC_MEMORY            (TPM_RC_WARN + 0x004u)
#define TPM_RC_SESSION_HANDLES   (TPM_RC_WARN + 0x005u)
#define TPM_RC_OBJECT_HANDLES    (TPM_RC_WARN + 0x006u)
#define TPM_RC_LOCALITY          (TPM_RC_WARN + 0x007u)
#define TPM_RC_YIELDED           (TPM_RC_WARN + 0x008u)
#define TPM_RC_CANCELED          (TPM_RC_WARN + 0x009u)
#define TPM_RC_TESTING           (TPM_RC_WARN + 0x00Au)
#define TPM_RC_REFERENCE_H0      (TPM_RC_WARN + 0x010u)
#define TPM_RC_REFERENCE_H1      (TPM_RC_WARN + 0x011u)
#define TPM_RC_REFERENCE_H2      (TPM_RC_WARN + 0x012u)
#define TPM_RC_REFERENCE_H3      (TPM_RC_WARN + 0x013u)
#define TPM_RC_REFERENCE_H4      (TPM_RC_WARN + 0x014u)
#define TPM_RC_REFERENCE_H5      (TPM_RC_WARN + 0x015u)
#define TPM_RC_REFERENCE_H6      (TPM_RC_WARN + 0x016u)
#define TPM_RC_REFERENCE_S0      (TPM_RC_WARN + 0x018u)
#define TPM_RC_REFERENCE_S1      (TPM_RC_WARN + 0x019u)
#define TPM_RC_REFERENCE_S2      (TPM_RC_WARN + 0x01Au)
#define TPM_RC_REFERENCE_S3      (TPM_RC_WARN + 0x01Bu)
#define TPM_RC_REFERENCE_S4      (TPM_RC_WARN + 0x01Cu)
#define TPM_RC_REFERENCE_S5      (TPM_RC_WARN + 0x01Du)
#define TPM_RC_REFERENCE_S6      (TPM_RC_WARN + 0x01Eu)
#define TPM_RC_NV_RATE           (TPM_RC_WARN + 0x020u)
#define TPM_RC_LOCKOUT           (TPM_RC_WARN + 0x021u)
#define TPM_RC_RETRY             (TPM_RC_WARN + 0x022u)
#define TPM_RC_NV_UNAVAILABLE    (TPM_RC_WARN + 0x023u)

/* Static scratch buffer for header decode / PCR helpers (no stack bloat). */
static BYTE g_scratch_buf[TPM2_MAX_BUFFER_SIZE + 64u];

/* Freestanding byte helpers using volatile pointers to prevent clang from
 * emitting memcpy/memset/memcmp imports. */
INTERNAL void vcopy(BYTE *dst, const BYTE *src, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    for (DWORD i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

INTERNAL void vzero(BYTE *dst, DWORD n) {
    volatile BYTE *d = (volatile BYTE *)dst;
    for (DWORD i = 0; i < n; i++) {
        d[i] = 0;
    }
}

INTERNAL DWORD vstrlen(const BYTE *s) {
    DWORD n = 0;
    while (s[n] != 0) {
        n++;
    }
    return n;
}

INTERNAL int copy_cstr(const BYTE *src, BYTE *out, DWORD out_cap) {
    if (!src) {
        return TPM2_WIRE_ERR_ARG;
    }
    DWORD len = vstrlen(src);
    if (!out || out_cap == 0) {
        return (int)len;
    }
    DWORD n = (len < out_cap - 1u) ? len : (out_cap - 1u);
    vcopy(out, src, n);
    out[n] = 0;
    return (int)len;
}

/* Big-endian scalar helpers */
INTERNAL WORD read_be16(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

INTERNAL DWORD read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           (DWORD)p[3];
}

INTERNAL void write_be16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v >> 8);
    p[1] = (BYTE)(v & 0xFFu);
}

INTERNAL void write_be32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v >> 24);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8) & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL int is_valid_frame_tag(WORD tag) {
    return (tag == TPM_ST_NO_SESSIONS || tag == TPM_ST_SESSIONS) ? 1 : 0;
}

/* Exported scratch buffer access for JS callers that prefer zero alloc. */
WASM_EXPORT BYTE *tpm2_scratch_ptr(void) {
    return g_scratch_buf;
}

WASM_EXPORT DWORD tpm2_scratch_size(void) {
    return (DWORD)sizeof(g_scratch_buf);
}

/* -------------------------------------------------------------------------
 * 10-byte TPM 2.0 header encode / decode / validate
 * ------------------------------------------------------------------------- */

WASM_EXPORT int tpm2_header_encode(BYTE *out, DWORD out_cap,
                                   WORD tag, DWORD total_size, DWORD code) {
    if (!out || out_cap < TPM2_HEADER_SIZE) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    if (!is_valid_frame_tag(tag)) {
        return TPM2_WIRE_ERR_TAG;
    }
    if (total_size < TPM2_HEADER_SIZE) {
        return TPM2_WIRE_ERR_SIZE;
    }
    write_be16(out + 0, tag);
    write_be32(out + 2, total_size);
    write_be32(out + 6, code);
    return (int)TPM2_HEADER_SIZE;
}

WASM_EXPORT int tpm2_header_decode(const BYTE *in, DWORD in_len,
                                   WORD *out_tag, DWORD *out_size,
                                   DWORD *out_code) {
    if (!in) {
        return TPM2_WIRE_ERR_ARG;
    }
    if (in_len < TPM2_HEADER_SIZE) {
        return TPM2_WIRE_ERR_SHORT;
    }
    WORD tag = read_be16(in + 0);
    DWORD size = read_be32(in + 2);
    DWORD code = read_be32(in + 6);
    if (!is_valid_frame_tag(tag)) {
        return TPM2_WIRE_ERR_TAG;
    }
    if (size < TPM2_HEADER_SIZE) {
        return TPM2_WIRE_ERR_SIZE;
    }
    if (out_tag)  *out_tag  = tag;
    if (out_size) *out_size = size;
    if (out_code) *out_code = code;
    return (int)TPM2_HEADER_SIZE;
}

WASM_EXPORT int tpm2_header_validate(const BYTE *in, DWORD in_len) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD code = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &code);
    if (rc < 0) {
        return rc;
    }
    if (size > in_len) {
        return TPM2_WIRE_ERR_SHORT;
    }
    return 1;
}

WASM_EXPORT int tpm2_header_patch_size(BYTE *buf, DWORD buf_cap, DWORD total_size) {
    if (!buf || buf_cap < TPM2_HEADER_SIZE) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    if (total_size < TPM2_HEADER_SIZE || total_size > buf_cap) {
        return TPM2_WIRE_ERR_SIZE;
    }
    write_be32(buf + 2, total_size);
    return TPM2_WIRE_OK;
}

WASM_EXPORT int tpm2_header_tag(const BYTE *in, DWORD in_len) {
    if (!in || in_len < 2u) {
        return TPM2_WIRE_ERR_SHORT;
    }
    return (int)read_be16(in + 0);
}

WASM_EXPORT DWORD tpm2_header_size(const BYTE *in, DWORD in_len) {
    if (!in || in_len < 6u) {
        return 0u;
    }
    return read_be32(in + 2);
}

WASM_EXPORT DWORD tpm2_header_code(const BYTE *in, DWORD in_len) {
    if (!in || in_len < TPM2_HEADER_SIZE) {
        return 0u;
    }
    return read_be32(in + 6);
}

/* -------------------------------------------------------------------------
 * TPM2B sized buffer encode / decode
 * ------------------------------------------------------------------------- */

WASM_EXPORT int tpm2b_encode(BYTE *out, DWORD out_cap,
                             const BYTE *data, DWORD data_len) {
    if (!out) {
        return TPM2_WIRE_ERR_ARG;
    }
    if (data_len > 0xFFFFu) {
        return TPM2_WIRE_ERR_SIZE;
    }
    if (data_len > 0 && !data) {
        return TPM2_WIRE_ERR_ARG;
    }
    DWORD total = 2u + data_len;
    if (out_cap < total) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    write_be16(out, (WORD)data_len);
    if (data_len > 0) {
        vcopy(out + 2, data, data_len);
    }
    return (int)total;
}

WASM_EXPORT int tpm2b_decode(const BYTE *in, DWORD in_len,
                             BYTE *out_data, DWORD out_cap,
                             DWORD *out_len) {
    if (!in) {
        return TPM2_WIRE_ERR_ARG;
    }
    if (in_len < 2u) {
        return TPM2_WIRE_ERR_SHORT;
    }
    DWORD sz = (DWORD)read_be16(in);
    DWORD total = 2u + sz;
    if (in_len < total) {
        return TPM2_WIRE_ERR_SHORT;
    }
    if (out_data) {
        if (out_cap < sz) {
            return TPM2_WIRE_ERR_OVERFLOW;
        }
        if (sz > 0) {
            vcopy(out_data, in + 2, sz);
        }
    }
    if (out_len) {
        *out_len = sz;
    }
    return (int)total;
}

WASM_EXPORT int tpm2b_decode_bounded(const BYTE *in, DWORD in_len,
                                     DWORD max_buf_size,
                                     BYTE *out_data, DWORD out_cap,
                                     DWORD *out_len) {
    if (!in || in_len < 2u) {
        return TPM2_WIRE_ERR_SHORT;
    }
    DWORD sz = (DWORD)read_be16(in);
    if (sz > max_buf_size) {
        return TPM2_WIRE_ERR_SIZE;
    }
    return tpm2b_decode(in, in_len, out_data, out_cap, out_len);
}

WASM_EXPORT int tpm2b_digest_encode(BYTE *out, DWORD out_cap,
                                    const BYTE *digest, DWORD digest_len) {
    if (digest_len > TPM2_MAX_DIGEST_SIZE) {
        return TPM2_WIRE_ERR_SIZE;
    }
    return tpm2b_encode(out, out_cap, digest, digest_len);
}

WASM_EXPORT int tpm2b_digest_decode(const BYTE *in, DWORD in_len,
                                    BYTE *out_digest, DWORD out_cap,
                                    DWORD *out_len) {
    return tpm2b_decode_bounded(in, in_len, TPM2_MAX_DIGEST_SIZE,
                                out_digest, out_cap, out_len);
}

WASM_EXPORT int tpm2b_max_buffer_encode(BYTE *out, DWORD out_cap,
                                        const BYTE *data, DWORD data_len) {
    if (data_len > TPM2_MAX_BUFFER_SIZE) {
        return TPM2_WIRE_ERR_SIZE;
    }
    return tpm2b_encode(out, out_cap, data, data_len);
}

WASM_EXPORT int tpm2b_max_buffer_decode(const BYTE *in, DWORD in_len,
                                        BYTE *out_data, DWORD out_cap,
                                        DWORD *out_len) {
    return tpm2b_decode_bounded(in, in_len, TPM2_MAX_BUFFER_SIZE,
                                out_data, out_cap, out_len);
}

/* -------------------------------------------------------------------------
 * Hash digest length & PCR selection bitmask helpers
 * ------------------------------------------------------------------------- */

WASM_EXPORT DWORD tpm2_hash_digest_size(WORD hash_alg) {
    switch (hash_alg) {
        case TPM_ALG_SHA1:     return 20u;
        case TPM_ALG_SHA256:   return 32u;
        case TPM_ALG_SM3_256:  return 32u;
        case TPM_ALG_SHA3_256: return 32u;
        case TPM_ALG_SHA384:   return 48u;
        case TPM_ALG_SHA3_384: return 48u;
        case TPM_ALG_SHA512:   return 64u;
        case TPM_ALG_SHA3_512: return 64u;
        default:               return 0u;
    }
}

WASM_EXPORT int tpm2_pcr_sel_set_bit(BYTE *sel_bytes, BYTE sizeof_select,
                                     BYTE pcr_index) {
    if (!sel_bytes || sizeof_select == 0 || sizeof_select > TPM2_MAX_PCR_SELECT) {
        return TPM2_WIRE_ERR_ARG;
    }
    DWORD byte_idx = (DWORD)(pcr_index >> 3);
    if (byte_idx >= (DWORD)sizeof_select) {
        return TPM2_WIRE_ERR_RANGE;
    }
    sel_bytes[byte_idx] |= (BYTE)(1u << (pcr_index & 7u));
    return TPM2_WIRE_OK;
}

WASM_EXPORT int tpm2_pcr_sel_clear_bit(BYTE *sel_bytes, BYTE sizeof_select,
                                       BYTE pcr_index) {
    if (!sel_bytes || sizeof_select == 0 || sizeof_select > TPM2_MAX_PCR_SELECT) {
        return TPM2_WIRE_ERR_ARG;
    }
    DWORD byte_idx = (DWORD)(pcr_index >> 3);
    if (byte_idx >= (DWORD)sizeof_select) {
        return TPM2_WIRE_ERR_RANGE;
    }
    sel_bytes[byte_idx] &= (BYTE)~(1u << (pcr_index & 7u));
    return TPM2_WIRE_OK;
}

WASM_EXPORT int tpm2_pcr_sel_test_bit(const BYTE *sel_bytes, BYTE sizeof_select,
                                      BYTE pcr_index) {
    if (!sel_bytes || sizeof_select == 0 || sizeof_select > TPM2_MAX_PCR_SELECT) {
        return TPM2_WIRE_ERR_ARG;
    }
    DWORD byte_idx = (DWORD)(pcr_index >> 3);
    if (byte_idx >= (DWORD)sizeof_select) {
        return 0;
    }
    return (sel_bytes[byte_idx] & (BYTE)(1u << (pcr_index & 7u))) ? 1 : 0;
}

WASM_EXPORT int tpm2_pcr_sel_popcount(const BYTE *sel_bytes, BYTE sizeof_select) {
    if (!sel_bytes || sizeof_select > TPM2_MAX_PCR_SELECT) {
        return TPM2_WIRE_ERR_ARG;
    }
    int count = 0;
    for (BYTE i = 0; i < sizeof_select; i++) {
        BYTE b = sel_bytes[i];
        while (b != 0) {
            count += (int)(b & 1u);
            b = (BYTE)(b >> 1);
        }
    }
    return count;
}

WASM_EXPORT int tpm2_pcr_sel_from_mask(DWORD mask, BYTE *out_sel,
                                       BYTE sizeof_select) {
    if (!out_sel || sizeof_select == 0 || sizeof_select > TPM2_MAX_PCR_SELECT) {
        return TPM2_WIRE_ERR_ARG;
    }
    for (BYTE i = 0; i < sizeof_select; i++) {
        out_sel[i] = (BYTE)((mask >> (i * 8u)) & 0xFFu);
    }
    return (int)sizeof_select;
}

WASM_EXPORT DWORD tpm2_pcr_sel_to_mask(const BYTE *sel_bytes,
                                       BYTE sizeof_select) {
    if (!sel_bytes || sizeof_select == 0 || sizeof_select > TPM2_MAX_PCR_SELECT) {
        return 0u;
    }
    DWORD mask = 0u;
    for (BYTE i = 0; i < sizeof_select; i++) {
        mask |= ((DWORD)sel_bytes[i]) << (i * 8u);
    }
    return mask;
}

/* TPMS_PCR_SELECTION: hash (u16 BE) | sizeofSelect (u8) | pcrSelect[n] */
WASM_EXPORT int tpm2_tpms_pcr_sel_encode(BYTE *out, DWORD out_cap,
                                         WORD hash_alg, BYTE sizeof_select,
                                         const BYTE *pcr_select) {
    if (!out) {
        return TPM2_WIRE_ERR_ARG;
    }
    if (sizeof_select == 0 || sizeof_select > TPM2_MAX_PCR_SELECT) {
        return TPM2_WIRE_ERR_SIZE;
    }
    if (!pcr_select) {
        return TPM2_WIRE_ERR_ARG;
    }
    DWORD total = 3u + (DWORD)sizeof_select;
    if (out_cap < total) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    write_be16(out + 0, hash_alg);
    out[2] = sizeof_select;
    vcopy(out + 3, pcr_select, sizeof_select);
    return (int)total;
}

WASM_EXPORT int tpm2_tpms_pcr_sel_decode(const BYTE *in, DWORD in_len,
                                         WORD *out_hash_alg,
                                         BYTE *out_sizeof_select,
                                         BYTE *out_pcr_select,
                                         DWORD out_select_cap) {
    if (!in || in_len < 3u) {
        return TPM2_WIRE_ERR_SHORT;
    }
    WORD hash_alg = read_be16(in + 0);
    BYTE sz = in[2];
    if (sz > TPM2_MAX_PCR_SELECT) {
        return TPM2_WIRE_ERR_SIZE;
    }
    DWORD total = 3u + (DWORD)sz;
    if (in_len < total) {
        return TPM2_WIRE_ERR_SHORT;
    }
    if (out_pcr_select) {
        if (out_select_cap < (DWORD)sz) {
            return TPM2_WIRE_ERR_OVERFLOW;
        }
        if (sz > 0) {
            vcopy(out_pcr_select, in + 3, sz);
        }
    }
    if (out_hash_alg)      *out_hash_alg      = hash_alg;
    if (out_sizeof_select) *out_sizeof_select = sz;
    return (int)total;
}

/* Measure wire byte length of a TPML_PCR_SELECTION starting at in[0..in_len]. */
WASM_EXPORT int tpm2_tpml_pcr_sel_wire_size(const BYTE *in, DWORD in_len,
                                            DWORD *out_count) {
    if (!in || in_len < 4u) {
        return TPM2_WIRE_ERR_SHORT;
    }
    DWORD count = read_be32(in);
    if (count > TPM2_MAX_PCR_BANKS) {
        return TPM2_WIRE_ERR_COUNT;
    }
    DWORD off = 4u;
    for (DWORD i = 0; i < count; i++) {
        if (in_len < off + 3u) {
            return TPM2_WIRE_ERR_SHORT;
        }
        BYTE sz = in[off + 2u];
        if (sz > TPM2_MAX_PCR_SELECT) {
            return TPM2_WIRE_ERR_SIZE;
        }
        if (in_len < off + 3u + (DWORD)sz) {
            return TPM2_WIRE_ERR_SHORT;
        }
        off += 3u + (DWORD)sz;
    }
    if (out_count) {
        *out_count = count;
    }
    return (int)off;
}

/* Encode single-bank TPML_PCR_SELECTION (common case for TPM2_PCR_Read). */
WASM_EXPORT int tpm2_tpml_pcr_sel_encode_single(BYTE *out, DWORD out_cap,
                                                WORD hash_alg,
                                                BYTE sizeof_select,
                                                const BYTE *pcr_select) {
    if (!out || out_cap < 4u) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    write_be32(out, 1u);
    int n = tpm2_tpms_pcr_sel_encode(out + 4, out_cap - 4u,
                                     hash_alg, sizeof_select, pcr_select);
    if (n < 0) {
        return n;
    }
    return 4 + n;
}

/* Encode single-bank TPML_PCR_SELECTION using a 32-bit PCR mask. */
WASM_EXPORT int tpm2_tpml_pcr_sel_encode_mask(BYTE *out, DWORD out_cap,
                                              WORD hash_alg,
                                              BYTE sizeof_select,
                                              DWORD pcr_mask) {
    BYTE sel[TPM2_MAX_PCR_SELECT];
    int rc = tpm2_pcr_sel_from_mask(pcr_mask, sel, sizeof_select);
    if (rc < 0) {
        return rc;
    }
    return tpm2_tpml_pcr_sel_encode_single(out, out_cap, hash_alg,
                                           sizeof_select, sel);
}

/* Extract bank index `idx` from an encoded TPML_PCR_SELECTION. */
WASM_EXPORT int tpm2_tpml_pcr_sel_get(const BYTE *in, DWORD in_len,
                                      DWORD idx, WORD *out_hash_alg,
                                      BYTE *out_sizeof_select,
                                      BYTE *out_pcr_select,
                                      DWORD out_select_cap) {
    DWORD count = 0;
    int total = tpm2_tpml_pcr_sel_wire_size(in, in_len, &count);
    if (total < 0) {
        return total;
    }
    if (idx >= count) {
        return TPM2_WIRE_ERR_RANGE;
    }
    DWORD off = 4u;
    for (DWORD i = 0; i < idx; i++) {
        off += 3u + (DWORD)in[off + 2u];
    }
    return tpm2_tpms_pcr_sel_decode(in + off, in_len - off,
                                    out_hash_alg, out_sizeof_select,
                                    out_pcr_select, out_select_cap);
}

/* -------------------------------------------------------------------------
 * Generic response helpers & RC decoding
 * ------------------------------------------------------------------------- */

WASM_EXPORT int tpm2_build_error_response(BYTE *out, DWORD out_cap,
                                          DWORD response_code) {
    return tpm2_header_encode(out, out_cap, TPM_ST_NO_SESSIONS,
                              TPM2_HEADER_SIZE, response_code);
}

WASM_EXPORT int tpm2_rc_is_format_one(DWORD rc) {
    return ((rc & TPM_RC_FMT1) != 0u) ? 1 : 0;
}

WASM_EXPORT int tpm2_rc_is_warning(DWORD rc) {
    return ((rc & 0x00000F80u) == TPM_RC_WARN) ? 1 : 0;
}

WASM_EXPORT int tpm2_rc_is_error(DWORD rc) {
    return (rc != TPM_RC_SUCCESS) ? 1 : 0;
}

/* For Format-1 codes, bits 11:8 hold P/S/N: bit 6 (0x40) = param vs handle/session.
 * Returns parameter index (1..15) or 0 if not applicable. */
WASM_EXPORT DWORD tpm2_rc_param_index(DWORD rc) {
    if (!tpm2_rc_is_format_one(rc)) {
        return 0u;
    }
    return (rc >> 8) & 0x0Fu;
}

WASM_EXPORT DWORD tpm2_rc_base_code(DWORD rc) {
    if (tpm2_rc_is_format_one(rc)) {
        return rc & 0x000000BFu;
    }
    return rc;
}

/* -------------------------------------------------------------------------
 * Command builders & parsers
 * ------------------------------------------------------------------------- */

/* TPM2_Startup (0x00000144): header(10) + startupType(2) = 12 bytes */
WASM_EXPORT int tpm2_build_startup(BYTE *out, DWORD out_cap, WORD startup_type) {
    if (startup_type != TPM_SU_CLEAR && startup_type != TPM_SU_STATE) {
        return TPM2_WIRE_ERR_ARG;
    }
    if (!out || out_cap < 12u) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    tpm2_header_encode(out, out_cap, TPM_ST_NO_SESSIONS, 12u, TPM_CC_Startup);
    write_be16(out + 10, startup_type);
    return 12;
}

WASM_EXPORT int tpm2_parse_startup(const BYTE *in, DWORD in_len,
                                   WORD *out_startup_type) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD cc = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &cc);
    if (rc < 0) return rc;
    if (cc != TPM_CC_Startup) return TPM2_WIRE_ERR_CODE;
    if (size != 12u || in_len < 12u) return TPM2_WIRE_ERR_SIZE;
    if (out_startup_type) {
        *out_startup_type = read_be16(in + 10);
    }
    return 12;
}

/* TPM2_Shutdown (0x00000145): header(10) + shutdownType(2) = 12 bytes */
WASM_EXPORT int tpm2_build_shutdown(BYTE *out, DWORD out_cap, WORD shutdown_type) {
    if (shutdown_type != TPM_SU_CLEAR && shutdown_type != TPM_SU_STATE) {
        return TPM2_WIRE_ERR_ARG;
    }
    if (!out || out_cap < 12u) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    tpm2_header_encode(out, out_cap, TPM_ST_NO_SESSIONS, 12u, TPM_CC_Shutdown);
    write_be16(out + 10, shutdown_type);
    return 12;
}

WASM_EXPORT int tpm2_parse_shutdown(const BYTE *in, DWORD in_len,
                                    WORD *out_shutdown_type) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD cc = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &cc);
    if (rc < 0) return rc;
    if (cc != TPM_CC_Shutdown) return TPM2_WIRE_ERR_CODE;
    if (size != 12u || in_len < 12u) return TPM2_WIRE_ERR_SIZE;
    if (out_shutdown_type) {
        *out_shutdown_type = read_be16(in + 10);
    }
    return 12;
}

/* TPM2_SelfTest (0x00000143): header(10) + fullTest(1) = 11 bytes */
WASM_EXPORT int tpm2_build_selftest(BYTE *out, DWORD out_cap, BYTE full_test) {
    if (!out || out_cap < 11u) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    tpm2_header_encode(out, out_cap, TPM_ST_NO_SESSIONS, 11u, TPM_CC_SelfTest);
    out[10] = full_test ? 1u : 0u;
    return 11;
}

WASM_EXPORT int tpm2_parse_selftest(const BYTE *in, DWORD in_len,
                                    BYTE *out_full_test) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD cc = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &cc);
    if (rc < 0) return rc;
    if (cc != TPM_CC_SelfTest) return TPM2_WIRE_ERR_CODE;
    if (size != 11u || in_len < 11u) return TPM2_WIRE_ERR_SIZE;
    if (out_full_test) {
        *out_full_test = in[10] ? 1u : 0u;
    }
    return 11;
}

/* TPM2_GetRandom (0x0000017B): header(10) + bytesRequested(2) = 12 bytes */
WASM_EXPORT int tpm2_build_get_random(BYTE *out, DWORD out_cap,
                                      WORD bytes_requested) {
    if (!out || out_cap < 12u) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    tpm2_header_encode(out, out_cap, TPM_ST_NO_SESSIONS, 12u, TPM_CC_GetRandom);
    write_be16(out + 10, bytes_requested);
    return 12;
}

WASM_EXPORT int tpm2_parse_get_random(const BYTE *in, DWORD in_len,
                                      WORD *out_bytes_requested) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD cc = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &cc);
    if (rc < 0) return rc;
    if (cc != TPM_CC_GetRandom) return TPM2_WIRE_ERR_CODE;
    if (size != 12u || in_len < 12u) return TPM2_WIRE_ERR_SIZE;
    if (out_bytes_requested) {
        *out_bytes_requested = read_be16(in + 10);
    }
    return 12;
}

WASM_EXPORT int tpm2_build_get_random_rsp(BYTE *out, DWORD out_cap,
                                          const BYTE *rand_bytes,
                                          DWORD rand_len) {
    if (!out || out_cap < TPM2_HEADER_SIZE + 2u) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    int n = tpm2b_digest_encode(out + TPM2_HEADER_SIZE,
                                out_cap - TPM2_HEADER_SIZE,
                                rand_bytes, rand_len);
    if (n < 0) return n;
    DWORD total = TPM2_HEADER_SIZE + (DWORD)n;
    tpm2_header_encode(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_RC_SUCCESS);
    return (int)total;
}

WASM_EXPORT int tpm2_parse_get_random_rsp(const BYTE *in, DWORD in_len,
                                          BYTE *out_rand, DWORD out_cap,
                                          DWORD *out_len) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD rsp_code = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &rsp_code);
    if (rc < 0) return rc;
    if (rsp_code != TPM_RC_SUCCESS) return (int)rsp_code;
    if (size > in_len || size < TPM2_HEADER_SIZE + 2u) {
        return TPM2_WIRE_ERR_SHORT;
    }
    int n = tpm2b_digest_decode(in + TPM2_HEADER_SIZE, size - TPM2_HEADER_SIZE,
                                out_rand, out_cap, out_len);
    if (n < 0) return n;
    return TPM2_WIRE_OK;
}

/* TPM2_GetCapability (0x0000017A):
 * header(10) + capability(4) + property(4) + propertyCount(4) = 22 bytes */
WASM_EXPORT int tpm2_build_get_capability(BYTE *out, DWORD out_cap,
                                          DWORD capability, DWORD property,
                                          DWORD property_count) {
    if (!out || out_cap < 22u) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    tpm2_header_encode(out, out_cap, TPM_ST_NO_SESSIONS, 22u,
                       TPM_CC_GetCapability);
    write_be32(out + 10, capability);
    write_be32(out + 14, property);
    write_be32(out + 18, property_count);
    return 22;
}

WASM_EXPORT int tpm2_parse_get_capability(const BYTE *in, DWORD in_len,
                                          DWORD *out_capability,
                                          DWORD *out_property,
                                          DWORD *out_property_count) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD cc = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &cc);
    if (rc < 0) return rc;
    if (cc != TPM_CC_GetCapability) return TPM2_WIRE_ERR_CODE;
    if (size != 22u || in_len < 22u) return TPM2_WIRE_ERR_SIZE;
    if (out_capability)     *out_capability     = read_be32(in + 10);
    if (out_property)       *out_property       = read_be32(in + 14);
    if (out_property_count) *out_property_count = read_be32(in + 18);
    return 22;
}

WASM_EXPORT int tpm2_parse_get_capability_rsp(const BYTE *in, DWORD in_len,
                                              BYTE *out_more_data,
                                              DWORD *out_capability,
                                              DWORD *out_data_offset,
                                              DWORD *out_data_len) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD rsp_code = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &rsp_code);
    if (rc < 0) return rc;
    if (rsp_code != TPM_RC_SUCCESS) return (int)rsp_code;
    if (size > in_len || size < 15u) return TPM2_WIRE_ERR_SHORT;
    if (out_more_data)   *out_more_data   = in[10] ? 1u : 0u;
    if (out_capability)  *out_capability  = read_be32(in + 11);
    if (out_data_offset) *out_data_offset = 15u;
    if (out_data_len)    *out_data_len    = size - 15u;
    return TPM2_WIRE_OK;
}

/* Build a TPM2_GetCapability response carrying TPML_TAGGED_TPM_PROPERTY.
 * tags[] and vals[] each have prop_count DWORD entries. */
WASM_EXPORT int tpm2_build_get_cap_props_rsp(BYTE *out, DWORD out_cap,
                                             BYTE more_data,
                                             const DWORD *tags,
                                             const DWORD *vals,
                                             DWORD prop_count) {
    if (!out) return TPM2_WIRE_ERR_ARG;
    if (prop_count > 0 && (!tags || !vals)) return TPM2_WIRE_ERR_ARG;
    DWORD total = 19u + prop_count * 8u;
    if (out_cap < total) return TPM2_WIRE_ERR_OVERFLOW;
    tpm2_header_encode(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_RC_SUCCESS);
    out[10] = more_data ? 1u : 0u;
    write_be32(out + 11, TPM_CAP_TPM_PROPERTIES);
    write_be32(out + 15, prop_count);
    DWORD off = 19u;
    for (DWORD i = 0; i < prop_count; i++) {
        write_be32(out + off, tags[i]);
        write_be32(out + off + 4u, vals[i]);
        off += 8u;
    }
    return (int)total;
}

/* TPM2_PCR_Read (0x0000017E):
 * header(10) + TPML_PCR_SELECTION pcrSelectionIn */
WASM_EXPORT int tpm2_build_pcr_read(BYTE *out, DWORD out_cap,
                                    WORD hash_alg, BYTE sizeof_select,
                                    DWORD pcr_mask) {
    if (!out || out_cap < TPM2_HEADER_SIZE) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    int sel_len = tpm2_tpml_pcr_sel_encode_mask(out + TPM2_HEADER_SIZE,
                                                out_cap - TPM2_HEADER_SIZE,
                                                hash_alg, sizeof_select,
                                                pcr_mask);
    if (sel_len < 0) return sel_len;
    DWORD total = TPM2_HEADER_SIZE + (DWORD)sel_len;
    tpm2_header_encode(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_CC_PCR_Read);
    return (int)total;
}

WASM_EXPORT int tpm2_parse_pcr_read(const BYTE *in, DWORD in_len,
                                    DWORD *out_bank_count,
                                    DWORD *out_sel_offset,
                                    DWORD *out_sel_len) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD cc = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &cc);
    if (rc < 0) return rc;
    if (cc != TPM_CC_PCR_Read) return TPM2_WIRE_ERR_CODE;
    if (size > in_len || size < TPM2_HEADER_SIZE + 4u) {
        return TPM2_WIRE_ERR_SHORT;
    }
    DWORD count = 0;
    int sel_len = tpm2_tpml_pcr_sel_wire_size(in + TPM2_HEADER_SIZE,
                                              size - TPM2_HEADER_SIZE, &count);
    if (sel_len < 0) return sel_len;
    if (out_bank_count) *out_bank_count = count;
    if (out_sel_offset) *out_sel_offset = TPM2_HEADER_SIZE;
    if (out_sel_len)    *out_sel_len    = (DWORD)sel_len;
    return (int)(TPM2_HEADER_SIZE + (DWORD)sel_len);
}

WASM_EXPORT int tpm2_parse_pcr_read_rsp(const BYTE *in, DWORD in_len,
                                        DWORD *out_update_counter,
                                        DWORD *out_sel_offset,
                                        DWORD *out_sel_len,
                                        DWORD *out_digest_count,
                                        DWORD *out_digests_offset) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD rsp_code = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &rsp_code);
    if (rc < 0) return rc;
    if (rsp_code != TPM_RC_SUCCESS) return (int)rsp_code;
    if (size > in_len || size < 18u) return TPM2_WIRE_ERR_SHORT;
    DWORD update_cnt = read_be32(in + 10);
    DWORD sel_off = 14u;
    DWORD bank_count = 0;
    int sel_len = tpm2_tpml_pcr_sel_wire_size(in + sel_off, size - sel_off,
                                              &bank_count);
    if (sel_len < 0) return sel_len;
    (void)bank_count;
    DWORD dig_off = sel_off + (DWORD)sel_len;
    if (size < dig_off + 4u) return TPM2_WIRE_ERR_SHORT;
    DWORD dig_count = read_be32(in + dig_off);
    DWORD cur = dig_off + 4u;
    for (DWORD i = 0; i < dig_count; i++) {
        if (size < cur + 2u) return TPM2_WIRE_ERR_SHORT;
        DWORD dsz = (DWORD)read_be16(in + cur);
        if (dsz > TPM2_MAX_DIGEST_SIZE || size < cur + 2u + dsz) {
            return TPM2_WIRE_ERR_SHORT;
        }
        cur += 2u + dsz;
    }
    if (out_update_counter) *out_update_counter = update_cnt;
    if (out_sel_offset)     *out_sel_offset     = sel_off;
    if (out_sel_len)        *out_sel_len        = (DWORD)sel_len;
    if (out_digest_count)   *out_digest_count   = dig_count;
    if (out_digests_offset) *out_digests_offset = dig_off + 4u;
    return TPM2_WIRE_OK;
}

/* TPM2_Hash (0x0000017D):
 * header(10) + TPM2B_MAX_BUFFER(data) + hashAlg(2) + hierarchy(4) */
WASM_EXPORT int tpm2_build_hash(BYTE *out, DWORD out_cap,
                                const BYTE *data, DWORD data_len,
                                WORD hash_alg, DWORD hierarchy) {
    if (!out || out_cap < TPM2_HEADER_SIZE + 8u) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    int dlen = tpm2b_max_buffer_encode(out + TPM2_HEADER_SIZE,
                                       out_cap - TPM2_HEADER_SIZE,
                                       data, data_len);
    if (dlen < 0) return dlen;
    DWORD off = TPM2_HEADER_SIZE + (DWORD)dlen;
    if (out_cap < off + 6u) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    write_be16(out + off, hash_alg);
    write_be32(out + off + 2u, hierarchy);
    DWORD total = off + 6u;
    tpm2_header_encode(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_CC_Hash);
    return (int)total;
}

WASM_EXPORT int tpm2_parse_hash(const BYTE *in, DWORD in_len,
                                BYTE *out_data, DWORD out_data_cap,
                                DWORD *out_data_len,
                                WORD *out_hash_alg,
                                DWORD *out_hierarchy) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD cc = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &cc);
    if (rc < 0) return rc;
    if (cc != TPM_CC_Hash) return TPM2_WIRE_ERR_CODE;
    if (size > in_len || size < TPM2_HEADER_SIZE + 8u) {
        return TPM2_WIRE_ERR_SHORT;
    }
    int consumed = tpm2b_max_buffer_decode(in + TPM2_HEADER_SIZE,
                                           size - TPM2_HEADER_SIZE,
                                           out_data, out_data_cap,
                                           out_data_len);
    if (consumed < 0) return consumed;
    DWORD off = TPM2_HEADER_SIZE + (DWORD)consumed;
    if (size < off + 6u) return TPM2_WIRE_ERR_SHORT;
    if (out_hash_alg)  *out_hash_alg  = read_be16(in + off);
    if (out_hierarchy) *out_hierarchy = read_be32(in + off + 2u);
    return (int)(off + 6u);
}

WASM_EXPORT int tpm2_build_hash_rsp(BYTE *out, DWORD out_cap,
                                    const BYTE *digest, DWORD digest_len,
                                    DWORD hierarchy,
                                    const BYTE *ticket_digest,
                                    DWORD ticket_digest_len) {
    if (!out || out_cap < TPM2_HEADER_SIZE + 10u) {
        return TPM2_WIRE_ERR_OVERFLOW;
    }
    int hlen = tpm2b_digest_encode(out + TPM2_HEADER_SIZE,
                                   out_cap - TPM2_HEADER_SIZE,
                                   digest, digest_len);
    if (hlen < 0) return hlen;
    DWORD off = TPM2_HEADER_SIZE + (DWORD)hlen;
    if (out_cap < off + 6u) return TPM2_WIRE_ERR_OVERFLOW;
    /* TPMT_TK_HASHCHECK: tag(2) + hierarchy(4) + TPM2B_DIGEST(digest) */
    write_be16(out + off, TPM_ST_HASHCHECK);
    write_be32(out + off + 2u, hierarchy);
    off += 6u;
    int tlen = tpm2b_digest_encode(out + off, out_cap - off,
                                   ticket_digest, ticket_digest_len);
    if (tlen < 0) return tlen;
    DWORD total = off + (DWORD)tlen;
    tpm2_header_encode(out, out_cap, TPM_ST_NO_SESSIONS, total, TPM_RC_SUCCESS);
    return (int)total;
}

WASM_EXPORT int tpm2_parse_hash_rsp(const BYTE *in, DWORD in_len,
                                    BYTE *out_digest, DWORD out_digest_cap,
                                    DWORD *out_digest_len,
                                    WORD *out_ticket_tag,
                                    DWORD *out_ticket_hierarchy) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD rsp_code = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &rsp_code);
    if (rc < 0) return rc;
    if (rsp_code != TPM_RC_SUCCESS) return (int)rsp_code;
    if (size > in_len || size < TPM2_HEADER_SIZE + 10u) {
        return TPM2_WIRE_ERR_SHORT;
    }
    int consumed = tpm2b_digest_decode(in + TPM2_HEADER_SIZE,
                                       size - TPM2_HEADER_SIZE,
                                       out_digest, out_digest_cap,
                                       out_digest_len);
    if (consumed < 0) return consumed;
    DWORD off = TPM2_HEADER_SIZE + (DWORD)consumed;
    if (size < off + 8u) return TPM2_WIRE_ERR_SHORT;
    WORD tk_tag = read_be16(in + off);
    DWORD tk_hier = read_be32(in + off + 2u);
    if (out_ticket_tag)       *out_ticket_tag       = tk_tag;
    if (out_ticket_hierarchy) *out_ticket_hierarchy = tk_hier;
    return TPM2_WIRE_OK;
}

/* TPM2_Clear (0x00000126):
 * header(10, TPM_ST_SESSIONS) + authHandle(4) + authSize(4)
 * + [TPMS_AUTH_COMMAND: sessionHandle(4) + nonce(2+n) + sessionAttrs(1) + hmac(2+m)]
 * Total with empty TPM_RS_PW session = 10 + 4 + 4 + 9 = 27 bytes. */
WASM_EXPORT int tpm2_build_clear(BYTE *out, DWORD out_cap, DWORD auth_handle,
                                 const BYTE *auth_pw, DWORD auth_pw_len) {
    if (!out) return TPM2_WIRE_ERR_ARG;
    if (auth_pw_len > 0 && !auth_pw) return TPM2_WIRE_ERR_ARG;
    if (auth_pw_len > TPM2_MAX_DIGEST_SIZE) return TPM2_WIRE_ERR_SIZE;
    DWORD auth_area_len = 4u + 2u + 1u + 2u + auth_pw_len;
    DWORD total = 10u + 4u + 4u + auth_area_len;
    if (out_cap < total) return TPM2_WIRE_ERR_OVERFLOW;
    tpm2_header_encode(out, out_cap, TPM_ST_SESSIONS, total, TPM_CC_Clear);
    write_be32(out + 10, auth_handle);
    write_be32(out + 14, auth_area_len);
    write_be32(out + 18, TPM_RS_PW);
    write_be16(out + 22, 0u);  /* nonceCaller size = 0 */
    out[24] = 0u;              /* sessionAttributes = 0 */
    write_be16(out + 25, (WORD)auth_pw_len);
    if (auth_pw_len > 0) {
        vcopy(out + 27, auth_pw, auth_pw_len);
    }
    return (int)total;
}

WASM_EXPORT int tpm2_parse_clear(const BYTE *in, DWORD in_len,
                                 DWORD *out_auth_handle,
                                 DWORD *out_auth_size) {
    WORD tag = 0;
    DWORD size = 0;
    DWORD cc = 0;
    int rc = tpm2_header_decode(in, in_len, &tag, &size, &cc);
    if (rc < 0) return rc;
    if (cc != TPM_CC_Clear) return TPM2_WIRE_ERR_CODE;
    if (tag != TPM_ST_SESSIONS) return TPM2_WIRE_ERR_TAG;
    if (size > in_len || size < 18u) return TPM2_WIRE_ERR_SHORT;
    DWORD handle = read_be32(in + 10);
    DWORD auth_sz = read_be32(in + 14);
    if (size < 18u + auth_sz) return TPM2_WIRE_ERR_SHORT;
    if (out_auth_handle) *out_auth_handle = handle;
    if (out_auth_size)   *out_auth_size   = auth_sz;
    return (int)(18u + auth_sz);
}

/* -------------------------------------------------------------------------
 * Name lookup tables (TPM_CC, TPM_RC, TPM_ALG_ID, TPM_CAP, TPM_ST, TPM_RH)
 * ------------------------------------------------------------------------- */

INTERNAL const BYTE *lookup_cc_name(DWORD cc) {
    switch (cc) {
        case TPM_CC_NV_UndefineSpaceSpecial:     return (const BYTE *)"NV_UndefineSpaceSpecial";
        case TPM_CC_EvictControl:                return (const BYTE *)"EvictControl";
        case TPM_CC_HierarchyControl:            return (const BYTE *)"HierarchyControl";
        case TPM_CC_NV_UndefineSpace:            return (const BYTE *)"NV_UndefineSpace";
        case TPM_CC_ChangeEPS:                   return (const BYTE *)"ChangeEPS";
        case TPM_CC_ChangePPS:                   return (const BYTE *)"ChangePPS";
        case TPM_CC_Clear:                       return (const BYTE *)"Clear";
        case TPM_CC_ClearControl:                return (const BYTE *)"ClearControl";
        case TPM_CC_ClockSet:                    return (const BYTE *)"ClockSet";
        case TPM_CC_HierarchyChangeAuth:         return (const BYTE *)"HierarchyChangeAuth";
        case TPM_CC_NV_DefineSpace:              return (const BYTE *)"NV_DefineSpace";
        case TPM_CC_PCR_Allocate:                return (const BYTE *)"PCR_Allocate";
        case TPM_CC_PCR_SetAuthPolicy:           return (const BYTE *)"PCR_SetAuthPolicy";
        case TPM_CC_PP_Commands:                 return (const BYTE *)"PP_Commands";
        case TPM_CC_SetPrimaryPolicy:            return (const BYTE *)"SetPrimaryPolicy";
        case TPM_CC_CreatePrimary:               return (const BYTE *)"CreatePrimary";
        case TPM_CC_NV_Increment:                return (const BYTE *)"NV_Increment";
        case TPM_CC_NV_SetBits:                  return (const BYTE *)"NV_SetBits";
        case TPM_CC_NV_Write:                    return (const BYTE *)"NV_Write";
        case TPM_CC_NV_WriteLock:                return (const BYTE *)"NV_WriteLock";
        case TPM_CC_DictionaryAttackLockReset:   return (const BYTE *)"DictionaryAttackLockReset";
        case TPM_CC_DictionaryAttackParameters:  return (const BYTE *)"DictionaryAttackParameters";
        case TPM_CC_NV_ChangeAuth:               return (const BYTE *)"NV_ChangeAuth";
        case TPM_CC_PCR_Event:                   return (const BYTE *)"PCR_Event";
        case TPM_CC_PCR_Reset:                   return (const BYTE *)"PCR_Reset";
        case TPM_CC_SequenceComplete:            return (const BYTE *)"SequenceComplete";
        case TPM_CC_SetAlgorithmSet:             return (const BYTE *)"SetAlgorithmSet";
        case TPM_CC_SetCommandCodeAuditStatus:   return (const BYTE *)"SetCommandCodeAuditStatus";
        case TPM_CC_IncrementalSelfTest:         return (const BYTE *)"IncrementalSelfTest";
        case TPM_CC_SelfTest:                    return (const BYTE *)"SelfTest";
        case TPM_CC_Startup:                     return (const BYTE *)"Startup";
        case TPM_CC_Shutdown:                    return (const BYTE *)"Shutdown";
        case TPM_CC_StirRandom:                  return (const BYTE *)"StirRandom";
        case TPM_CC_ActivateCredential:          return (const BYTE *)"ActivateCredential";
        case TPM_CC_Certify:                     return (const BYTE *)"Certify";
        case TPM_CC_CertifyCreation:             return (const BYTE *)"CertifyCreation";
        case TPM_CC_Duplicate:                   return (const BYTE *)"Duplicate";
        case TPM_CC_GetTime:                     return (const BYTE *)"GetTime";
        case TPM_CC_NV_Read:                     return (const BYTE *)"NV_Read";
        case TPM_CC_NV_ReadLock:                 return (const BYTE *)"NV_ReadLock";
        case TPM_CC_PolicySecret:                return (const BYTE *)"PolicySecret";
        case TPM_CC_Create:                      return (const BYTE *)"Create";
        case TPM_CC_HMAC:                        return (const BYTE *)"HMAC";
        case TPM_CC_Import:                      return (const BYTE *)"Import";
        case TPM_CC_Load:                        return (const BYTE *)"Load";
        case TPM_CC_Quote:                       return (const BYTE *)"Quote";
        case TPM_CC_SequenceUpdate:              return (const BYTE *)"SequenceUpdate";
        case TPM_CC_Sign:                        return (const BYTE *)"Sign";
        case TPM_CC_Unseal:                      return (const BYTE *)"Unseal";
        case TPM_CC_PolicySigned:                return (const BYTE *)"PolicySigned";
        case TPM_CC_ContextLoad:                 return (const BYTE *)"ContextLoad";
        case TPM_CC_ContextSave:                 return (const BYTE *)"ContextSave";
        case TPM_CC_EncryptDecrypt:              return (const BYTE *)"EncryptDecrypt";
        case TPM_CC_FlushContext:                return (const BYTE *)"FlushContext";
        case TPM_CC_LoadExternal:                return (const BYTE *)"LoadExternal";
        case TPM_CC_MakeCredential:              return (const BYTE *)"MakeCredential";
        case TPM_CC_NV_ReadPublic:               return (const BYTE *)"NV_ReadPublic";
        case TPM_CC_PolicyAuthValue:             return (const BYTE *)"PolicyAuthValue";
        case TPM_CC_PolicyCommandCode:           return (const BYTE *)"PolicyCommandCode";
        case TPM_CC_PolicyOR:                    return (const BYTE *)"PolicyOR";
        case TPM_CC_ReadPublic:                  return (const BYTE *)"ReadPublic";
        case TPM_CC_StartAuthSession:            return (const BYTE *)"StartAuthSession";
        case TPM_CC_VerifySignature:             return (const BYTE *)"VerifySignature";
        case TPM_CC_GetCapability:               return (const BYTE *)"GetCapability";
        case TPM_CC_GetRandom:                   return (const BYTE *)"GetRandom";
        case TPM_CC_GetTestResult:               return (const BYTE *)"GetTestResult";
        case TPM_CC_Hash:                        return (const BYTE *)"Hash";
        case TPM_CC_PCR_Read:                    return (const BYTE *)"PCR_Read";
        case TPM_CC_PolicyPCR:                   return (const BYTE *)"PolicyPCR";
        case TPM_CC_ReadClock:                   return (const BYTE *)"ReadClock";
        case TPM_CC_PCR_Extend:                  return (const BYTE *)"PCR_Extend";
        case TPM_CC_EventSequenceComplete:       return (const BYTE *)"EventSequenceComplete";
        case TPM_CC_HashSequenceStart:           return (const BYTE *)"HashSequenceStart";
        case TPM_CC_PolicyGetDigest:             return (const BYTE *)"PolicyGetDigest";
        case TPM_CC_TestParms:                   return (const BYTE *)"TestParms";
        case TPM_CC_PolicyPassword:              return (const BYTE *)"PolicyPassword";
        default:                                 return (const BYTE *)"UNKNOWN_CC";
    }
}

INTERNAL const BYTE *lookup_rc_name(DWORD rc) {
    DWORD base = tpm2_rc_base_code(rc);
    switch (base) {
        case TPM_RC_SUCCESS:           return (const BYTE *)"TPM_RC_SUCCESS";
        case TPM_RC_BAD_TAG:           return (const BYTE *)"TPM_RC_BAD_TAG";
        case TPM_RC_INITIALIZE:        return (const BYTE *)"TPM_RC_INITIALIZE";
        case TPM_RC_FAILURE:           return (const BYTE *)"TPM_RC_FAILURE";
        case TPM_RC_SEQUENCE:          return (const BYTE *)"TPM_RC_SEQUENCE";
        case TPM_RC_PRIVATE:           return (const BYTE *)"TPM_RC_PRIVATE";
        case TPM_RC_HMAC:              return (const BYTE *)"TPM_RC_HMAC";
        case TPM_RC_DISABLED:          return (const BYTE *)"TPM_RC_DISABLED";
        case TPM_RC_EXCLUSIVE:         return (const BYTE *)"TPM_RC_EXCLUSIVE";
        case TPM_RC_AUTH_TYPE:         return (const BYTE *)"TPM_RC_AUTH_TYPE";
        case TPM_RC_AUTH_MISSING:      return (const BYTE *)"TPM_RC_AUTH_MISSING";
        case TPM_RC_POLICY:            return (const BYTE *)"TPM_RC_POLICY";
        case TPM_RC_PCR:               return (const BYTE *)"TPM_RC_PCR";
        case TPM_RC_PCR_CHANGED:       return (const BYTE *)"TPM_RC_PCR_CHANGED";
        case TPM_RC_UPGRADE:           return (const BYTE *)"TPM_RC_UPGRADE";
        case TPM_RC_TOO_MANY_CONTEXTS: return (const BYTE *)"TPM_RC_TOO_MANY_CONTEXTS";
        case TPM_RC_AUTH_UNAVAILABLE:  return (const BYTE *)"TPM_RC_AUTH_UNAVAILABLE";
        case TPM_RC_REBOOT:            return (const BYTE *)"TPM_RC_REBOOT";
        case TPM_RC_UNBALANCED:        return (const BYTE *)"TPM_RC_UNBALANCED";
        case TPM_RC_COMMAND_SIZE:      return (const BYTE *)"TPM_RC_COMMAND_SIZE";
        case TPM_RC_COMMAND_CODE:      return (const BYTE *)"TPM_RC_COMMAND_CODE";
        case TPM_RC_AUTHSIZE:          return (const BYTE *)"TPM_RC_AUTHSIZE";
        case TPM_RC_AUTH_CONTEXT:      return (const BYTE *)"TPM_RC_AUTH_CONTEXT";
        case TPM_RC_NV_RANGE:          return (const BYTE *)"TPM_RC_NV_RANGE";
        case TPM_RC_NV_SIZE:           return (const BYTE *)"TPM_RC_NV_SIZE";
        case TPM_RC_NV_LOCKED:         return (const BYTE *)"TPM_RC_NV_LOCKED";
        case TPM_RC_NV_AUTHORIZATION:  return (const BYTE *)"TPM_RC_NV_AUTHORIZATION";
        case TPM_RC_NV_UNINITIALIZED:  return (const BYTE *)"TPM_RC_NV_UNINITIALIZED";
        case TPM_RC_NV_SPACE:          return (const BYTE *)"TPM_RC_NV_SPACE";
        case TPM_RC_NV_DEFINED:        return (const BYTE *)"TPM_RC_NV_DEFINED";
        case TPM_RC_BAD_CONTEXT:       return (const BYTE *)"TPM_RC_BAD_CONTEXT";
        case TPM_RC_CPHASH:            return (const BYTE *)"TPM_RC_CPHASH";
        case TPM_RC_PARENT:            return (const BYTE *)"TPM_RC_PARENT";
        case TPM_RC_NEEDS_TEST:        return (const BYTE *)"TPM_RC_NEEDS_TEST";
        case TPM_RC_NO_RESULT:         return (const BYTE *)"TPM_RC_NO_RESULT";
        case TPM_RC_SENSITIVE:         return (const BYTE *)"TPM_RC_SENSITIVE";
        /* Format-1 base codes */
        case TPM_RC_ASYMMETRIC:        return (const BYTE *)"TPM_RC_ASYMMETRIC";
        case TPM_RC_ATTRIBUTES:        return (const BYTE *)"TPM_RC_ATTRIBUTES";
        case TPM_RC_HASH:              return (const BYTE *)"TPM_RC_HASH";
        case TPM_RC_VALUE:             return (const BYTE *)"TPM_RC_VALUE";
        case TPM_RC_HIERARCHY:         return (const BYTE *)"TPM_RC_HIERARCHY";
        case TPM_RC_KEY_SIZE:          return (const BYTE *)"TPM_RC_KEY_SIZE";
        case TPM_RC_MGF:               return (const BYTE *)"TPM_RC_MGF";
        case TPM_RC_MODE:              return (const BYTE *)"TPM_RC_MODE";
        case TPM_RC_TYPE:              return (const BYTE *)"TPM_RC_TYPE";
        case TPM_RC_HANDLE:            return (const BYTE *)"TPM_RC_HANDLE";
        case TPM_RC_KDF:               return (const BYTE *)"TPM_RC_KDF";
        case TPM_RC_RANGE:             return (const BYTE *)"TPM_RC_RANGE";
        case TPM_RC_AUTH_FAIL:         return (const BYTE *)"TPM_RC_AUTH_FAIL";
        case TPM_RC_NONCE:             return (const BYTE *)"TPM_RC_NONCE";
        case TPM_RC_PP:                return (const BYTE *)"TPM_RC_PP";
        case TPM_RC_SCHEME:            return (const BYTE *)"TPM_RC_SCHEME";
        case TPM_RC_SIZE:              return (const BYTE *)"TPM_RC_SIZE";
        case TPM_RC_SYMMETRIC:         return (const BYTE *)"TPM_RC_SYMMETRIC";
        case TPM_RC_TAG:               return (const BYTE *)"TPM_RC_TAG";
        case TPM_RC_SELECTOR:          return (const BYTE *)"TPM_RC_SELECTOR";
        case TPM_RC_INSUFFICIENT:      return (const BYTE *)"TPM_RC_INSUFFICIENT";
        case TPM_RC_SIGNATURE:         return (const BYTE *)"TPM_RC_SIGNATURE";
        case TPM_RC_KEY:               return (const BYTE *)"TPM_RC_KEY";
        case TPM_RC_POLICY_FAIL:       return (const BYTE *)"TPM_RC_POLICY_FAIL";
        case TPM_RC_INTEGRITY:         return (const BYTE *)"TPM_RC_INTEGRITY";
        case TPM_RC_TICKET:            return (const BYTE *)"TPM_RC_TICKET";
        case TPM_RC_RESERVED_BITS:     return (const BYTE *)"TPM_RC_RESERVED_BITS";
        case TPM_RC_BAD_AUTH:          return (const BYTE *)"TPM_RC_BAD_AUTH";
        case TPM_RC_EXPIRED:           return (const BYTE *)"TPM_RC_EXPIRED";
        case TPM_RC_POLICY_CC:         return (const BYTE *)"TPM_RC_POLICY_CC";
        case TPM_RC_BINDING:           return (const BYTE *)"TPM_RC_BINDING";
        case TPM_RC_CURVE:             return (const BYTE *)"TPM_RC_CURVE";
        case TPM_RC_ECC_POINT:         return (const BYTE *)"TPM_RC_ECC_POINT";
        /* Warning codes */
        case TPM_RC_CONTEXT_GAP:       return (const BYTE *)"TPM_RC_CONTEXT_GAP";
        case TPM_RC_OBJECT_MEMORY:     return (const BYTE *)"TPM_RC_OBJECT_MEMORY";
        case TPM_RC_SESSION_MEMORY:    return (const BYTE *)"TPM_RC_SESSION_MEMORY";
        case TPM_RC_MEMORY:            return (const BYTE *)"TPM_RC_MEMORY";
        case TPM_RC_SESSION_HANDLES:   return (const BYTE *)"TPM_RC_SESSION_HANDLES";
        case TPM_RC_OBJECT_HANDLES:    return (const BYTE *)"TPM_RC_OBJECT_HANDLES";
        case TPM_RC_LOCALITY:          return (const BYTE *)"TPM_RC_LOCALITY";
        case TPM_RC_YIELDED:           return (const BYTE *)"TPM_RC_YIELDED";
        case TPM_RC_CANCELED:          return (const BYTE *)"TPM_RC_CANCELED";
        case TPM_RC_TESTING:           return (const BYTE *)"TPM_RC_TESTING";
        case TPM_RC_REFERENCE_H0:      return (const BYTE *)"TPM_RC_REFERENCE_H0";
        case TPM_RC_REFERENCE_H1:      return (const BYTE *)"TPM_RC_REFERENCE_H1";
        case TPM_RC_REFERENCE_H2:      return (const BYTE *)"TPM_RC_REFERENCE_H2";
        case TPM_RC_REFERENCE_H3:      return (const BYTE *)"TPM_RC_REFERENCE_H3";
        case TPM_RC_REFERENCE_H4:      return (const BYTE *)"TPM_RC_REFERENCE_H4";
        case TPM_RC_REFERENCE_H5:      return (const BYTE *)"TPM_RC_REFERENCE_H5";
        case TPM_RC_REFERENCE_H6:      return (const BYTE *)"TPM_RC_REFERENCE_H6";
        case TPM_RC_REFERENCE_S0:      return (const BYTE *)"TPM_RC_REFERENCE_S0";
        case TPM_RC_REFERENCE_S1:      return (const BYTE *)"TPM_RC_REFERENCE_S1";
        case TPM_RC_REFERENCE_S2:      return (const BYTE *)"TPM_RC_REFERENCE_S2";
        case TPM_RC_REFERENCE_S3:      return (const BYTE *)"TPM_RC_REFERENCE_S3";
        case TPM_RC_REFERENCE_S4:      return (const BYTE *)"TPM_RC_REFERENCE_S4";
        case TPM_RC_REFERENCE_S5:      return (const BYTE *)"TPM_RC_REFERENCE_S5";
        case TPM_RC_REFERENCE_S6:      return (const BYTE *)"TPM_RC_REFERENCE_S6";
        case TPM_RC_NV_RATE:           return (const BYTE *)"TPM_RC_NV_RATE";
        case TPM_RC_LOCKOUT:           return (const BYTE *)"TPM_RC_LOCKOUT";
        case TPM_RC_RETRY:             return (const BYTE *)"TPM_RC_RETRY";
        case TPM_RC_NV_UNAVAILABLE:    return (const BYTE *)"TPM_RC_NV_UNAVAILABLE";
        default:                       return (const BYTE *)"UNKNOWN_RC";
    }
}

INTERNAL const BYTE *lookup_alg_name(WORD alg) {
    switch (alg) {
        case TPM_ALG_ERROR:          return (const BYTE *)"ERROR";
        case TPM_ALG_RSA:            return (const BYTE *)"RSA";
        case TPM_ALG_TDES:           return (const BYTE *)"TDES";
        case TPM_ALG_SHA1:           return (const BYTE *)"SHA1";
        case TPM_ALG_HMAC:           return (const BYTE *)"HMAC";
        case TPM_ALG_AES:            return (const BYTE *)"AES";
        case TPM_ALG_MGF1:           return (const BYTE *)"MGF1";
        case TPM_ALG_KEYEDHASH:      return (const BYTE *)"KEYEDHASH";
        case TPM_ALG_XOR:            return (const BYTE *)"XOR";
        case TPM_ALG_SHA256:         return (const BYTE *)"SHA256";
        case TPM_ALG_SHA384:         return (const BYTE *)"SHA384";
        case TPM_ALG_SHA512:         return (const BYTE *)"SHA512";
        case TPM_ALG_NULL:           return (const BYTE *)"NULL";
        case TPM_ALG_SM3_256:        return (const BYTE *)"SM3_256";
        case TPM_ALG_SM4:            return (const BYTE *)"SM4";
        case TPM_ALG_RSASSA:         return (const BYTE *)"RSASSA";
        case TPM_ALG_RSAES:          return (const BYTE *)"RSAES";
        case TPM_ALG_RSAPSS:         return (const BYTE *)"RSAPSS";
        case TPM_ALG_OAEP:           return (const BYTE *)"OAEP";
        case TPM_ALG_ECDSA:          return (const BYTE *)"ECDSA";
        case TPM_ALG_ECDH:           return (const BYTE *)"ECDH";
        case TPM_ALG_ECDAA:          return (const BYTE *)"ECDAA";
        case TPM_ALG_SM2:            return (const BYTE *)"SM2";
        case TPM_ALG_ECSCHNORR:      return (const BYTE *)"ECSCHNORR";
        case TPM_ALG_ECMQV:          return (const BYTE *)"ECMQV";
        case TPM_ALG_KDF1_SP800_56A: return (const BYTE *)"KDF1_SP800_56A";
        case TPM_ALG_KDF2:           return (const BYTE *)"KDF2";
        case TPM_ALG_KDF1_SP800_108: return (const BYTE *)"KDF1_SP800_108";
        case TPM_ALG_ECC:            return (const BYTE *)"ECC";
        case TPM_ALG_SYMCIPHER:      return (const BYTE *)"SYMCIPHER";
        case TPM_ALG_CAMELLIA:       return (const BYTE *)"CAMELLIA";
        case TPM_ALG_SHA3_256:       return (const BYTE *)"SHA3_256";
        case TPM_ALG_SHA3_384:       return (const BYTE *)"SHA3_384";
        case TPM_ALG_SHA3_512:       return (const BYTE *)"SHA3_512";
        case TPM_ALG_CTR:            return (const BYTE *)"CTR";
        case TPM_ALG_OFB:            return (const BYTE *)"OFB";
        case TPM_ALG_CBC:            return (const BYTE *)"CBC";
        case TPM_ALG_CFB:            return (const BYTE *)"CFB";
        case TPM_ALG_ECB:            return (const BYTE *)"ECB";
        default:                     return (const BYTE *)"UNKNOWN_ALG";
    }
}

INTERNAL const BYTE *lookup_cap_name(DWORD cap) {
    switch (cap) {
        case TPM_CAP_ALGS:            return (const BYTE *)"ALGS";
        case TPM_CAP_HANDLES:         return (const BYTE *)"HANDLES";
        case TPM_CAP_COMMANDS:        return (const BYTE *)"COMMANDS";
        case TPM_CAP_PP_COMMANDS:     return (const BYTE *)"PP_COMMANDS";
        case TPM_CAP_AUDIT_COMMANDS:  return (const BYTE *)"AUDIT_COMMANDS";
        case TPM_CAP_PCRS:            return (const BYTE *)"PCRS";
        case TPM_CAP_TPM_PROPERTIES:  return (const BYTE *)"TPM_PROPERTIES";
        case TPM_CAP_PCR_PROPERTIES:  return (const BYTE *)"PCR_PROPERTIES";
        case TPM_CAP_ECC_CURVES:      return (const BYTE *)"ECC_CURVES";
        case TPM_CAP_AUTH_POLICIES:   return (const BYTE *)"AUTH_POLICIES";
        case TPM_CAP_VENDOR_PROPERTY: return (const BYTE *)"VENDOR_PROPERTY";
        default:                      return (const BYTE *)"UNKNOWN_CAP";
    }
}

INTERNAL const BYTE *lookup_st_name(WORD st) {
    switch (st) {
        case TPM_ST_RSP_COMMAND:          return (const BYTE *)"RSP_COMMAND";
        case TPM_ST_NULL:                 return (const BYTE *)"NULL";
        case TPM_ST_NO_SESSIONS:          return (const BYTE *)"NO_SESSIONS";
        case TPM_ST_SESSIONS:             return (const BYTE *)"SESSIONS";
        case TPM_ST_ATTEST_NV:            return (const BYTE *)"ATTEST_NV";
        case TPM_ST_ATTEST_COMMAND_AUDIT: return (const BYTE *)"ATTEST_COMMAND_AUDIT";
        case TPM_ST_ATTEST_SESSION_AUDIT: return (const BYTE *)"ATTEST_SESSION_AUDIT";
        case TPM_ST_ATTEST_CERTIFY:       return (const BYTE *)"ATTEST_CERTIFY";
        case TPM_ST_ATTEST_QUOTE:         return (const BYTE *)"ATTEST_QUOTE";
        case TPM_ST_ATTEST_TIME:          return (const BYTE *)"ATTEST_TIME";
        case TPM_ST_ATTEST_CREATION:      return (const BYTE *)"ATTEST_CREATION";
        case TPM_ST_CREATION:             return (const BYTE *)"CREATION";
        case TPM_ST_VERIFIED:             return (const BYTE *)"VERIFIED";
        case TPM_ST_AUTH_SECRET:          return (const BYTE *)"AUTH_SECRET";
        case TPM_ST_HASHCHECK:            return (const BYTE *)"HASHCHECK";
        case TPM_ST_AUTH_SIGNED:          return (const BYTE *)"AUTH_SIGNED";
        default:                          return (const BYTE *)"UNKNOWN_ST";
    }
}

INTERNAL const BYTE *lookup_rh_name(DWORD rh) {
    switch (rh) {
        case TPM_RH_OWNER:       return (const BYTE *)"OWNER";
        case TPM_RH_REVOKE:      return (const BYTE *)"REVOKE";
        case TPM_RH_TRANSPORT:   return (const BYTE *)"TRANSPORT";
        case TPM_RH_OPERATOR:    return (const BYTE *)"OPERATOR";
        case TPM_RH_ADMIN:       return (const BYTE *)"ADMIN";
        case TPM_RH_EK:          return (const BYTE *)"EK";
        case TPM_RH_NULL:        return (const BYTE *)"NULL";
        case TPM_RH_UNASSIGNED:  return (const BYTE *)"UNASSIGNED";
        case TPM_RS_PW:          return (const BYTE *)"RS_PW";
        case TPM_RH_LOCKOUT:     return (const BYTE *)"LOCKOUT";
        case TPM_RH_ENDORSEMENT: return (const BYTE *)"ENDORSEMENT";
        case TPM_RH_PLATFORM:    return (const BYTE *)"PLATFORM";
        case TPM_RH_PLATFORM_NV: return (const BYTE *)"PLATFORM_NV";
        case TPM_RH_FW_OWNER:    return (const BYTE *)"FW_OWNER";
        default:                 return (const BYTE *)"UNKNOWN_RH";
    }
}

WASM_EXPORT const BYTE *tpm2_cc_name(DWORD cc) {
    return lookup_cc_name(cc);
}

WASM_EXPORT int tpm2_cc_name_copy(DWORD cc, BYTE *out, DWORD out_cap) {
    return copy_cstr(lookup_cc_name(cc), out, out_cap);
}

WASM_EXPORT const BYTE *tpm2_rc_name(DWORD rc) {
    return lookup_rc_name(rc);
}

WASM_EXPORT int tpm2_rc_name_copy(DWORD rc, BYTE *out, DWORD out_cap) {
    return copy_cstr(lookup_rc_name(rc), out, out_cap);
}

WASM_EXPORT const BYTE *tpm2_alg_name(WORD alg) {
    return lookup_alg_name(alg);
}

WASM_EXPORT int tpm2_alg_name_copy(WORD alg, BYTE *out, DWORD out_cap) {
    return copy_cstr(lookup_alg_name(alg), out, out_cap);
}

WASM_EXPORT const BYTE *tpm2_cap_name(DWORD cap) {
    return lookup_cap_name(cap);
}

WASM_EXPORT int tpm2_cap_name_copy(DWORD cap, BYTE *out, DWORD out_cap) {
    return copy_cstr(lookup_cap_name(cap), out, out_cap);
}

WASM_EXPORT const BYTE *tpm2_st_name(WORD st) {
    return lookup_st_name(st);
}

WASM_EXPORT int tpm2_st_name_copy(WORD st, BYTE *out, DWORD out_cap) {
    return copy_cstr(lookup_st_name(st), out, out_cap);
}

WASM_EXPORT const BYTE *tpm2_rh_name(DWORD rh) {
    return lookup_rh_name(rh);
}

WASM_EXPORT int tpm2_rh_name_copy(DWORD rh, BYTE *out, DWORD out_cap) {
    return copy_cstr(lookup_rh_name(rh), out, out_cap);
}
