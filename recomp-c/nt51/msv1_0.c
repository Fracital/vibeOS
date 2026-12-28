/*
 * NT 5.1 (Windows XP SP1) msv1_0.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/ntlmsp.h:
 *       NTLMSSP_SIGNATURE, NTLM_MESSAGE_TYPE, NTLMSSP_NEGOTIATE_*,
 *       NTLMSSP_TARGET_TYPE_*, NEGOTIATE_MESSAGE, CHALLENGE_MESSAGE,
 *       AUTHENTICATE_MESSAGE, NTLMSSP_MESSAGE_SIGNATURE
 *   - public/sdk/inc/ntmsv1_0.h:
 *       MSV1_0_CHALLENGE_LENGTH, MSV1_0_OWF_PASSWORD_LENGTH,
 *       MSV1_0_USER_SESSION_KEY_LENGTH, MSV1_0_LANMAN_SESSION_KEY_LENGTH,
 *       MSV1_0_NTLM3_RESPONSE_LENGTH, MSV1_0_NTLM3_OWF_LENGTH,
 *       MSV1_0_AVID, MSV1_0_AV_PAIR, MSV1_0_AV_FLAG_FORCE_GUEST
 *   - ds/security/protocols/msv_sspi/context.cxx:
 *       SspContextGetMessage, SspContextCopyString,
 *       SspConvertRelativeToAbsolute, SsprCheckMinimumSecurity
 *   - ds/security/protocols/msv_sspi/ctxtsrv.cxx:
 *       NegotiateFlags selection logic for CHALLENGE_MESSAGE
 *   - ds/security/protocols/msv_sspi/nlmain.c:
 *       MsvpCalculateNtlm2Challenge, MsvpCalculateNtlm2SessionKeys,
 *       MsvpCalculateNtlm3Owf, MsvpLm3Response, MsvpNtlm3Response,
 *       MsvpAvlInit, MsvpAvlGet, MsvpAvlLen, MsvpAvlAdd, MsvpAvlSize,
 *       MsvpAvlToFlag
 *   - ds/security/protocols/msv_sspi/crc32.c:
 *       CRCTable, Crc32
 *
 * Also implements RFC 1320 MD4, RFC 1321 MD5, RFC 2104 HMAC-MD5, and
 * NT OWF password hashing (MD4(UTF-16LE(password))).
 *
 * Zero imports, static pools only, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t       BOOL;
typedef uint8_t       BYTE;
typedef uint8_t       UCHAR;
typedef uint16_t      WORD;
typedef uint16_t      USHORT;
typedef int32_t       INT;
typedef int32_t       LONG;
typedef uint32_t      DWORD;
typedef uint32_t      ULONG;
typedef uint64_t      ULONGLONG;
typedef uint64_t      ULONG64;
typedef uint32_t      NTSTATUS;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS / SSPI status codes ---- */

#define STATUS_SUCCESS                0x00000000U
#define STATUS_UNSUCCESSFUL           0xC0000001U
#define STATUS_INVALID_PARAMETER      0xC000000DU
#define STATUS_NO_MEMORY              0xC0000017U
#define STATUS_BUFFER_TOO_SMALL       0xC0000023U
#define STATUS_NOT_FOUND              0xC0000225U
#define STATUS_INSUFFICIENT_RESOURCES 0xC000009AU
#define SEC_E_INVALID_TOKEN           0x80090308U
#define SEC_E_BUFFER_TOO_SMALL        0x80090321U

/* ---- Constants from ntlmsp.h and ntmsv1_0.h ---- */

#define NTLMSSP_SIGNATURE_LEN            8U
#define NTLMSSP_MAX_TOKEN_SIZE           0x770U
#define NTLMSSP_KEY_SALT                 0xBDU
#define NTLM_SIGN_VERSION                1U
#define NTLMSSP_MESSAGE_SIGNATURE_SIZE   16U

#define MSV1_0_CHALLENGE_LENGTH          8U
#define MSV1_0_OWF_PASSWORD_LENGTH       16U
#define MSV1_0_USER_SESSION_KEY_LENGTH   16U
#define MSV1_0_LANMAN_SESSION_KEY_LENGTH 8U
#define MSV1_0_NTLM3_RESPONSE_LENGTH     16U
#define MSV1_0_NTLM3_OWF_LENGTH          16U
#define LM_RESPONSE_LENGTH               24U
#define NT_RESPONSE_LENGTH               24U
#define NTLM3_HEADER_LENGTH              28U /* RespType(1)+HiRespType(1)+Z(6)+TS(8)+CC(8)+Z(4) */
#define NTLM3_FULL_HEADER_LENGTH         44U /* Response(16) + NTLM3_HEADER_LENGTH(28) */

#define MSV1_0_AV_FLAG_FORCE_GUEST       0x00000001U
#define MSV1_0_AV_FLAG_MIC_PRESENT       0x00000002U

#define MD4_DIGEST_LEN                   16U
#define MD5_DIGEST_LEN                   16U
#define HMAC_BLOCK_SIZE                  64U

/* NTLM_MESSAGE_TYPE (ntlmsp.h) */
#define NtLmNegotiate    1U
#define NtLmChallenge    2U
#define NtLmAuthenticate 3U
#define NtLmUnknown      4U

/* NTLMSSP_NEGOTIATE_* flags (ntlmsp.h) */
#define NTLMSSP_NEGOTIATE_UNICODE                  0x00000001U
#define NTLMSSP_NEGOTIATE_OEM                      0x00000002U
#define NTLMSSP_REQUEST_TARGET                     0x00000004U
#define NTLMSSP_NEGOTIATE_SIGN                     0x00000010U
#define NTLMSSP_NEGOTIATE_SEAL                     0x00000020U
#define NTLMSSP_NEGOTIATE_DATAGRAM                 0x00000040U
#define NTLMSSP_NEGOTIATE_LM_KEY                   0x00000080U
#define NTLMSSP_NEGOTIATE_NETWARE                  0x00000100U
#define NTLMSSP_NEGOTIATE_NTLM                     0x00000200U
#define NTLMSSP_NEGOTIATE_NT_ONLY                  0x00000400U
#define NTLMSSP_NEGOTIATE_NULL_SESSION             0x00000800U
#define NTLMSSP_NEGOTIATE_OEM_DOMAIN_SUPPLIED      0x00001000U
#define NTLMSSP_NEGOTIATE_OEM_WORKSTATION_SUPPLIED 0x00002000U
#define NTLMSSP_NEGOTIATE_LOCAL_CALL               0x00004000U
#define NTLMSSP_NEGOTIATE_ALWAYS_SIGN              0x00008000U
#define NTLMSSP_TARGET_TYPE_DOMAIN                 0x00010000U
#define NTLMSSP_TARGET_TYPE_SERVER                 0x00020000U
#define NTLMSSP_TARGET_TYPE_SHARE                  0x00040000U
#define NTLMSSP_NEGOTIATE_NTLM2                    0x00080000U
#define NTLMSSP_NEGOTIATE_IDENTIFY                 0x00100000U
#define NTLMSSP_REQUEST_NON_NT_SESSION_KEY         0x00400000U
#define NTLMSSP_NEGOTIATE_TARGET_INFO              0x00800000U
#define NTLMSSP_NEGOTIATE_EXPORTED_CONTEXT         0x01000000U
#define NTLMSSP_NEGOTIATE_VERSION                  0x02000000U
#define NTLMSSP_NEGOTIATE_128                      0x20000000U
#define NTLMSSP_NEGOTIATE_KEY_EXCH                 0x40000000U
#define NTLMSSP_NEGOTIATE_56                       0x80000000U

/* MSV1_0_AVID (ntmsv1_0.h) */
#define MsvAvEOL             0U
#define MsvAvNbComputerName  1U
#define MsvAvNbDomainName    2U
#define MsvAvDnsComputerName 3U
#define MsvAvDnsDomainName   4U
#define MsvAvDnsTreeName     5U
#define MsvAvFlags           6U
#define MsvAvTimestamp       7U
#define MsvAvSingleHost      8U
#define MsvAvTargetName      9U
#define MsvAvChannelBindings 10U

/* Wire header sizes */
#define OLD_NEGOTIATE_SIZE     16U
#define NEGOTIATE_SIZE         32U
#define NEGOTIATE_VERSION_SIZE 40U
#define OLD_CHALLENGE_SIZE     32U
#define CHALLENGE_SIZE         48U
#define CHALLENGE_VERSION_SIZE 56U
#define OLD_AUTHENTICATE_SIZE  52U
#define AUTHENTICATE_SIZE      64U
#define AUTHENTICATE_FULL_SIZE 72U

/* Static scratch pools */
#define MSV_SCRATCH_SIZE       8192U
#define MSV_MSG_POOL_SIZE      4096U
#define MSV_AV_POOL_SIZE       2048U

/* ---- Freestanding memory helpers ---- */

static void msv_memcpy(void *dst, const void *src, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (n--) {
        *d++ = *s++;
    }
}

static void msv_memset(void *dst, BYTE val, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    while (n--) {
        *d++ = val;
    }
}

static INT msv_memcmp(const void *a, const void *b, uint32_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    while (n--) {
        if (*pa != *pb) {
            return (INT)(*pa) - (INT)(*pb);
        }
        pa++;
        pb++;
    }
    return 0;
}

static WORD msv_read_u16_le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

static DWORD msv_read_u32_le(const BYTE *p) {
    return (DWORD)p[0] |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

static void msv_write_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
}

static void msv_write_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
    p[2] = (BYTE)((v >> 16) & 0xFFU);
    p[3] = (BYTE)((v >> 24) & 0xFFU);
}

static void msv_write_u64_le(BYTE *p, ULONGLONG v) {
    msv_write_u32_le(p, (DWORD)(v & 0xFFFFFFFFULL));
    msv_write_u32_le(p + 4, (DWORD)((v >> 32) & 0xFFFFFFFFULL));
}

static void msv_write_str32(BYTE *p, WORD len, WORD max_len, DWORD offset) {
    msv_write_u16_le(p + 0, len);
    msv_write_u16_le(p + 2, max_len);
    msv_write_u32_le(p + 4, offset);
}

static void msv_read_str32(const BYTE *p, WORD *len, WORD *max_len, DWORD *offset) {
    *len = msv_read_u16_le(p + 0);
    *max_len = msv_read_u16_le(p + 2);
    *offset = msv_read_u32_le(p + 4);
}

static const BYTE g_ntlmssp_sig[NTLMSSP_SIGNATURE_LEN] = {
    'N', 'T', 'L', 'M', 'S', 'S', 'P', 0
};

/* Static pools for zero-import JS/wasm interop */
static BYTE g_scratch[MSV_SCRATCH_SIZE];
static BYTE g_msg_pool[MSV_MSG_POOL_SIZE];
static BYTE g_av_pool[MSV_AV_POOL_SIZE];

WASM_EXPORT BYTE *MsvGetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT DWORD MsvGetScratchSize(void) {
    return MSV_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *MsvGetMessagePool(void) {
    return g_msg_pool;
}

WASM_EXPORT DWORD MsvGetMessagePoolSize(void) {
    return MSV_MSG_POOL_SIZE;
}

WASM_EXPORT BYTE *MsvGetAvPool(void) {
    return g_av_pool;
}

WASM_EXPORT DWORD MsvGetAvPoolSize(void) {
    return MSV_AV_POOL_SIZE;
}

WASM_EXPORT void MsvResetPools(void) {
    msv_memset(g_scratch, 0, MSV_SCRATCH_SIZE);
    msv_memset(g_msg_pool, 0, MSV_MSG_POOL_SIZE);
    msv_memset(g_av_pool, 0, MSV_AV_POOL_SIZE);
}

/* ---- CRC-32 (ds/security/protocols/msv_sspi/crc32.c) ---- */

static const DWORD g_crc_table[256] = {
    0x00000000U, 0x77073096U, 0xEE0E612CU, 0x990951BAU, 0x076DC419U, 0x706AF48FU,
    0xE963A535U, 0x9E6495A3U, 0x0EDB8832U, 0x79DCB8A4U, 0xE0D5E91EU, 0x97D2D988U,
    0x09B64C2BU, 0x7EB17CBDU, 0xE7B82D07U, 0x90BF1D91U, 0x1DB71064U, 0x6AB020F2U,
    0xF3B97148U, 0x84BE41DEU, 0x1ADAD47DU, 0x6DDDE4EBU, 0xF4D4B551U, 0x83D385C7U,
    0x136C9856U, 0x646BA8C0U, 0xFD62F97AU, 0x8A65C9ECU, 0x14015C4FU, 0x63066CD9U,
    0xFA0F3D63U, 0x8D080DF5U, 0x3B6E20C8U, 0x4C69105EU, 0xD56041E4U, 0xA2677172U,
    0x3C03E4D1U, 0x4B04D447U, 0xD20D85FDU, 0xA50AB56BU, 0x35B5A8FAU, 0x42B2986CU,
    0xDBBBC9D6U, 0xACBCF940U, 0x32D86CE3U, 0x45DF5C75U, 0xDCD60DCFU, 0xABD13D59U,
    0x26D930ACU, 0x51DE003AU, 0xC8D75180U, 0xBFD06116U, 0x21B4F4B5U, 0x56B3C423U,
    0xCFBA9599U, 0xB8BDA50FU, 0x2802B89EU, 0x5F058808U, 0xC60CD9B2U, 0xB10BE924U,
    0x2F6F7C87U, 0x58684C11U, 0xC1611DABU, 0xB6662D3DU, 0x76DC4190U, 0x01DB7106U,
    0x98D220BCU, 0xEFD5102AU, 0x71B18589U, 0x06B6B51FU, 0x9FBFE4A5U, 0xE8B8D433U,
    0x7807C9A2U, 0x0F00F934U, 0x9609A88EU, 0xE10E9818U, 0x7F6A0DBBU, 0x086D3D2DU,
    0x91646C97U, 0xE6635C01U, 0x6B6B51F4U, 0x1C6C6162U, 0x856530D8U, 0xF262004EU,
    0x6C0695EDU, 0x1B01A57BU, 0x8208F4C1U, 0xF50FC457U, 0x65B0D9C6U, 0x12B7E950U,
    0x8BBEB8EAU, 0xFCB9887CU, 0x62DD1DDFU, 0x15DA2D49U, 0x8CD37CF3U, 0xFBD44C65U,
    0x4DB26158U, 0x3AB551CEU, 0xA3BC0074U, 0xD4BB30E2U, 0x4ADFA541U, 0x3DD895D7U,
    0xA4D1C46DU, 0xD3D6F4FBU, 0x4369E96AU, 0x346ED9FCU, 0xAD678846U, 0xDA60B8D0U,
    0x44042D73U, 0x33031DE5U, 0xAA0A4C5FU, 0xDD0D7CC9U, 0x5005713CU, 0x270241AAU,
    0xBE0B1010U, 0xC90C2086U, 0x5768B525U, 0x206F85B3U, 0xB966D409U, 0xCE61E49FU,
    0x5EDEF90EU, 0x29D9C998U, 0xB0D09822U, 0xC7D7A8B4U, 0x59B33D17U, 0x2EB40D81U,
    0xB7BD5C3BU, 0xC0BA6CADU, 0xEDB88320U, 0x9ABFB3B6U, 0x03B6E20CU, 0x74B1D29AU,
    0xEAD54739U, 0x9DD277AFU, 0x04DB2615U, 0x73DC1683U, 0xE3630B12U, 0x94643B84U,
    0x0D6D6A3EU, 0x7A6A5AA8U, 0xE40ECF0BU, 0x9309FF9DU, 0x0A00AE27U, 0x7D079EB1U,
    0xF00F9344U, 0x8708A3D2U, 0x1E01F268U, 0x6906C2FEU, 0xF762575DU, 0x806567CBU,
    0x196C3671U, 0x6E6B06E7U, 0xFED41B76U, 0x89D32BE0U, 0x10DA7A5AU, 0x67DD4ACCU,
    0xF9B9DF6FU, 0x8EBEEFF9U, 0x17B7BE43U, 0x60B08ED5U, 0xD6D6A3E8U, 0xA1D1937EU,
    0x38D8C2C4U, 0x4FDFF252U, 0xD1BB67F1U, 0xA6BC5767U, 0x3FB506DDU, 0x48B2364BU,
    0xD80D2BDAU, 0xAF0A1B4CU, 0x36034AF6U, 0x41047A60U, 0xDF60EFC3U, 0xA867DF55U,
    0x316E8EEFU, 0x4669BE79U, 0xCB61B38CU, 0xBC66831AU, 0x256FD2A0U, 0x5268E236U,
    0xCC0C7795U, 0xBB0B4703U, 0x220216B9U, 0x5505262FU, 0xC5BA3BBEU, 0xB2BD0B28U,
    0x2BB45A92U, 0x5CB36A04U, 0xC2D7FFA7U, 0xB5D0CF31U, 0x2CD99E8BU, 0x5BDEAE1DU,
    0x9B64C2B0U, 0xEC63F226U, 0x756AA39CU, 0x026D930AU, 0x9C0906A9U, 0xEB0E363FU,
    0x72076785U, 0x05005713U, 0x95BF4A82U, 0xE2B87A14U, 0x7BB12BAEU, 0x0CB61B38U,
    0x92D28E9BU, 0xE5D5BE0DU, 0x7CDCEFB7U, 0x0BDBDF21U, 0x86D3D2D4U, 0xF1D4E242U,
    0x68DDB3F8U, 0x1FDA836EU, 0x81BE16CDU, 0xF6B9265BU, 0x6FB077E1U, 0x18B74777U,
    0x88085AE6U, 0xFF0F6A70U, 0x66063BCAU, 0x11010B5CU, 0x8F659EFFU, 0xF862AE69U,
    0x616BFFD3U, 0x166CCF45U, 0xA00AE278U, 0xD70DD2EEU, 0x4E048354U, 0x3903B3C2U,
    0xA7672661U, 0xD06016F7U, 0x4969474DU, 0x3E6E77DBU, 0xAED16A4AU, 0xD9D65ADCU,
    0x40DF0B66U, 0x37D83BF0U, 0xA9BCAE53U, 0xDEBB9EC5U, 0x47B2CF7FU, 0x30B5FFE9U,
    0xBDBDF21CU, 0xCABAC28AU, 0x53B39330U, 0x24B4A3A6U, 0xBAD03605U, 0xCDD70693U,
    0x54DE5729U, 0x23D967BFU, 0xB3667A2EU, 0xC4614AB8U, 0x5D681B02U, 0x2A6F2B94U,
    0xB40BBE37U, 0xC30C8EA1U, 0x5A05DF1BU, 0x2D02EF8DU
};

WASM_EXPORT void Crc32(DWORD dwCrc, DWORD cbBuffer, const BYTE *pvBuffer, DWORD *pNewCrc) {
    DWORD i;
    if (pvBuffer == NULL || pNewCrc == NULL) {
        return;
    }
    for (i = 0; i < cbBuffer; i++) {
        dwCrc = (dwCrc >> 8) ^ g_crc_table[(BYTE)(dwCrc ^ pvBuffer[i])];
    }
    *pNewCrc = dwCrc;
}

/* ---- RFC 1320 MD4 ---- */

typedef struct {
    DWORD state[4];
    DWORD count[2];
    BYTE buffer[64];
} MSV_MD4_CTX;

static DWORD rotl32(DWORD x, DWORD n) {
    return (x << n) | (x >> (32U - n));
}

static DWORD md4_f(DWORD x, DWORD y, DWORD z) {
    return (x & y) | (~x & z);
}

static DWORD md4_g(DWORD x, DWORD y, DWORD z) {
    return (x & y) | (x & z) | (y & z);
}

static DWORD md4_h(DWORD x, DWORD y, DWORD z) {
    return x ^ y ^ z;
}

#define MD4_FF(a, b, c, d, x, s) do { (a) += md4_f((b), (c), (d)) + (x); (a) = rotl32((a), (s)); } while (0)
#define MD4_GG(a, b, c, d, x, s) do { (a) += md4_g((b), (c), (d)) + (x) + 0x5A827999U; (a) = rotl32((a), (s)); } while (0)
#define MD4_HH(a, b, c, d, x, s) do { (a) += md4_h((b), (c), (d)) + (x) + 0x6ED9EBA1U; (a) = rotl32((a), (s)); } while (0)

static void md4_transform(DWORD state[4], const BYTE block[64]) {
    DWORD a = state[0];
    DWORD b = state[1];
    DWORD c = state[2];
    DWORD d = state[3];
    DWORD x[16];
    DWORD i;

    for (i = 0; i < 16U; i++) {
        x[i] = msv_read_u32_le(block + (i * 4U));
    }

    /* Round 1 */
    MD4_FF(a, b, c, d, x[ 0],  3U); MD4_FF(d, a, b, c, x[ 1],  7U);
    MD4_FF(c, d, a, b, x[ 2], 11U); MD4_FF(b, c, d, a, x[ 3], 19U);
    MD4_FF(a, b, c, d, x[ 4],  3U); MD4_FF(d, a, b, c, x[ 5],  7U);
    MD4_FF(c, d, a, b, x[ 6], 11U); MD4_FF(b, c, d, a, x[ 7], 19U);
    MD4_FF(a, b, c, d, x[ 8],  3U); MD4_FF(d, a, b, c, x[ 9],  7U);
    MD4_FF(c, d, a, b, x[10], 11U); MD4_FF(b, c, d, a, x[11], 19U);
    MD4_FF(a, b, c, d, x[12],  3U); MD4_FF(d, a, b, c, x[13],  7U);
    MD4_FF(c, d, a, b, x[14], 11U); MD4_FF(b, c, d, a, x[15], 19U);

    /* Round 2 */
    MD4_GG(a, b, c, d, x[ 0],  3U); MD4_GG(d, a, b, c, x[ 4],  5U);
    MD4_GG(c, d, a, b, x[ 8],  9U); MD4_GG(b, c, d, a, x[12], 13U);
    MD4_GG(a, b, c, d, x[ 1],  3U); MD4_GG(d, a, b, c, x[ 5],  5U);
    MD4_GG(c, d, a, b, x[ 9],  9U); MD4_GG(b, c, d, a, x[13], 13U);
    MD4_GG(a, b, c, d, x[ 2],  3U); MD4_GG(d, a, b, c, x[ 6],  5U);
    MD4_GG(c, d, a, b, x[10],  9U); MD4_GG(b, c, d, a, x[14], 13U);
    MD4_GG(a, b, c, d, x[ 3],  3U); MD4_GG(d, a, b, c, x[ 7],  5U);
    MD4_GG(c, d, a, b, x[11],  9U); MD4_GG(b, c, d, a, x[15], 13U);

    /* Round 3 */
    MD4_HH(a, b, c, d, x[ 0],  3U); MD4_HH(d, a, b, c, x[ 8],  9U);
    MD4_HH(c, d, a, b, x[ 4], 11U); MD4_HH(b, c, d, a, x[12], 15U);
    MD4_HH(a, b, c, d, x[ 2],  3U); MD4_HH(d, a, b, c, x[10],  9U);
    MD4_HH(c, d, a, b, x[ 6], 11U); MD4_HH(b, c, d, a, x[14], 15U);
    MD4_HH(a, b, c, d, x[ 1],  3U); MD4_HH(d, a, b, c, x[ 9],  9U);
    MD4_HH(c, d, a, b, x[ 5], 11U); MD4_HH(b, c, d, a, x[13], 15U);
    MD4_HH(a, b, c, d, x[ 3],  3U); MD4_HH(d, a, b, c, x[11],  9U);
    MD4_HH(c, d, a, b, x[ 7], 11U); MD4_HH(b, c, d, a, x[15], 15U);

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;

    msv_memset(x, 0, sizeof(x));
}

static void md4_init(MSV_MD4_CTX *ctx) {
    ctx->count[0] = 0U;
    ctx->count[1] = 0U;
    ctx->state[0] = 0x67452301U;
    ctx->state[1] = 0xEFCDAB89U;
    ctx->state[2] = 0x98BADCFEU;
    ctx->state[3] = 0x10325476U;
}

static void md4_update(MSV_MD4_CTX *ctx, const BYTE *input, DWORD len) {
    DWORD idx = (ctx->count[0] >> 3) & 0x3FU;
    DWORD part_len = 64U - idx;
    DWORD i = 0U;

    ctx->count[0] += (len << 3);
    if (ctx->count[0] < (len << 3)) {
        ctx->count[1]++;
    }
    ctx->count[1] += (len >> 29);

    if (len >= part_len) {
        msv_memcpy(&ctx->buffer[idx], input, part_len);
        md4_transform(ctx->state, ctx->buffer);
        for (i = part_len; i + 63U < len; i += 64U) {
            md4_transform(ctx->state, &input[i]);
        }
        idx = 0U;
    }
    if (len > i) {
        msv_memcpy(&ctx->buffer[idx], &input[i], len - i);
    }
}

static void md4_final(MSV_MD4_CTX *ctx, BYTE digest[MD4_DIGEST_LEN]) {
    static const BYTE pad[64] = { 0x80U };
    BYTE bits[8];
    DWORD idx;
    DWORD pad_len;

    msv_write_u32_le(bits + 0, ctx->count[0]);
    msv_write_u32_le(bits + 4, ctx->count[1]);

    idx = (ctx->count[0] >> 3) & 0x3FU;
    pad_len = (idx < 56U) ? (56U - idx) : (120U - idx);
    md4_update(ctx, pad, pad_len);
    md4_update(ctx, bits, 8U);

    msv_write_u32_le(digest +  0, ctx->state[0]);
    msv_write_u32_le(digest +  4, ctx->state[1]);
    msv_write_u32_le(digest +  8, ctx->state[2]);
    msv_write_u32_le(digest + 12, ctx->state[3]);

    msv_memset(ctx, 0, sizeof(*ctx));
}

WASM_EXPORT void MsvMD4(const BYTE *input, DWORD len, BYTE digest[MD4_DIGEST_LEN]) {
    MSV_MD4_CTX ctx;
    if (digest == NULL) {
        return;
    }
    md4_init(&ctx);
    if (input != NULL && len > 0U) {
        md4_update(&ctx, input, len);
    }
    md4_final(&ctx, digest);
}

/* ---- RFC 1321 MD5 ---- */

typedef struct {
    DWORD state[4];
    DWORD count[2];
    BYTE buffer[64];
} MSV_MD5_CTX;

static const DWORD g_md5_k[64] = {
    0xD76AA478U, 0xE8C7B756U, 0x242070DBU, 0xC1BDCEEEU,
    0xF57C0FAFU, 0x4787C62AU, 0xA8304613U, 0xFD469501U,
    0x698098D8U, 0x8B44F7AFU, 0xFFFF5BB1U, 0x895CD7BEU,
    0x6B901122U, 0xFD987193U, 0xA679438EU, 0x49B40821U,
    0xF61E2562U, 0xC040B340U, 0x265E5A51U, 0xE9B6C7AAU,
    0xD62F105DU, 0x02441453U, 0xD8A1E681U, 0xE7D3FBC8U,
    0x21E1CDE6U, 0xC33707D6U, 0xF4D50D87U, 0x455A14EDU,
    0xA9E3E905U, 0xFCEFA3F8U, 0x676F02D9U, 0x8D2A4C8AU,
    0xFFFA3942U, 0x8771F681U, 0x6D9D6122U, 0xFDE5380CU,
    0xA4BEEA44U, 0x4BDECFA9U, 0xF6BB4B60U, 0xBEBFBC70U,
    0x289B7EC6U, 0xEAA127FAU, 0xD4EF3085U, 0x04881D05U,
    0xD9D4D039U, 0xE6DB99E5U, 0x1FA27CF8U, 0xC4AC5665U,
    0xF4292244U, 0x432AFF97U, 0xAB9423A7U, 0xFC93A039U,
    0x655B59C3U, 0x8F0CCC92U, 0xFFEFF47DU, 0x85845DD1U,
    0x6FA87E4FU, 0xFE2CE6E0U, 0xA3014314U, 0x4E0811A1U,
    0xF7537E82U, 0xBD3AF235U, 0x2AD7D2BBU, 0xEB86D391U
};

static const BYTE g_md5_s[64] = {
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20, 5,  9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
};

static void md5_transform(DWORD state[4], const BYTE block[64]) {
    DWORD a = state[0];
    DWORD b = state[1];
    DWORD c = state[2];
    DWORD d = state[3];
    DWORD m[16];
    DWORD i;

    for (i = 0U; i < 16U; i++) {
        m[i] = msv_read_u32_le(block + (i * 4U));
    }

    for (i = 0U; i < 64U; i++) {
        DWORD f;
        DWORD g;
        DWORD tmp;
        if (i < 16U) {
            f = (b & c) | (~b & d);
            g = i;
        } else if (i < 32U) {
            f = (d & b) | (~d & c);
            g = (5U * i + 1U) & 0x0FU;
        } else if (i < 48U) {
            f = b ^ c ^ d;
            g = (3U * i + 5U) & 0x0FU;
        } else {
            f = c ^ (b | ~d);
            g = (7U * i) & 0x0FU;
        }
        tmp = d;
        d = c;
        c = b;
        b = b + rotl32(a + f + g_md5_k[i] + m[g], (DWORD)g_md5_s[i]);
        a = tmp;
    }

    state[0] += a;
    state[1] += b;
    state[2] += c;
    state[3] += d;

    msv_memset(m, 0, sizeof(m));
}

static void md5_init(MSV_MD5_CTX *ctx) {
    ctx->count[0] = 0U;
    ctx->count[1] = 0U;
    ctx->state[0] = 0x67452301U;
    ctx->state[1] = 0xEFCDAB89U;
    ctx->state[2] = 0x98BADCFEU;
    ctx->state[3] = 0x10325476U;
}

static void md5_update(MSV_MD5_CTX *ctx, const BYTE *input, DWORD len) {
    DWORD idx = (ctx->count[0] >> 3) & 0x3FU;
    DWORD part_len = 64U - idx;
    DWORD i = 0U;

    ctx->count[0] += (len << 3);
    if (ctx->count[0] < (len << 3)) {
        ctx->count[1]++;
    }
    ctx->count[1] += (len >> 29);

    if (len >= part_len) {
        msv_memcpy(&ctx->buffer[idx], input, part_len);
        md5_transform(ctx->state, ctx->buffer);
        for (i = part_len; i + 63U < len; i += 64U) {
            md5_transform(ctx->state, &input[i]);
        }
        idx = 0U;
    }
    if (len > i) {
        msv_memcpy(&ctx->buffer[idx], &input[i], len - i);
    }
}

static void md5_final(MSV_MD5_CTX *ctx, BYTE digest[MD5_DIGEST_LEN]) {
    static const BYTE pad[64] = { 0x80U };
    BYTE bits[8];
    DWORD idx;
    DWORD pad_len;

    msv_write_u32_le(bits + 0, ctx->count[0]);
    msv_write_u32_le(bits + 4, ctx->count[1]);

    idx = (ctx->count[0] >> 3) & 0x3FU;
    pad_len = (idx < 56U) ? (56U - idx) : (120U - idx);
    md5_update(ctx, pad, pad_len);
    md5_update(ctx, bits, 8U);

    msv_write_u32_le(digest +  0, ctx->state[0]);
    msv_write_u32_le(digest +  4, ctx->state[1]);
    msv_write_u32_le(digest +  8, ctx->state[2]);
    msv_write_u32_le(digest + 12, ctx->state[3]);

    msv_memset(ctx, 0, sizeof(*ctx));
}

WASM_EXPORT void MsvMD5(const BYTE *input, DWORD len, BYTE digest[MD5_DIGEST_LEN]) {
    MSV_MD5_CTX ctx;
    if (digest == NULL) {
        return;
    }
    md5_init(&ctx);
    if (input != NULL && len > 0U) {
        md5_update(&ctx, input, len);
    }
    md5_final(&ctx, digest);
}

/* ---- RFC 2104 HMAC-MD5 ---- */

typedef struct {
    MSV_MD5_CTX inner;
    MSV_MD5_CTX outer;
} MSV_HMAC_MD5_CTX;

static void hmac_md5_init(MSV_HMAC_MD5_CTX *ctx, const BYTE *key, DWORD key_len) {
    BYTE k_pad[HMAC_BLOCK_SIZE];
    BYTE k_hash[MD5_DIGEST_LEN];
    BYTE ipad[HMAC_BLOCK_SIZE];
    BYTE opad[HMAC_BLOCK_SIZE];
    DWORD i;

    msv_memset(k_pad, 0, sizeof(k_pad));
    if (key != NULL && key_len > 0U) {
        if (key_len > HMAC_BLOCK_SIZE) {
            MsvMD5(key, key_len, k_hash);
            msv_memcpy(k_pad, k_hash, MD5_DIGEST_LEN);
        } else {
            msv_memcpy(k_pad, key, key_len);
        }
    }

    for (i = 0U; i < HMAC_BLOCK_SIZE; i++) {
        ipad[i] = (BYTE)(k_pad[i] ^ 0x36U);
        opad[i] = (BYTE)(k_pad[i] ^ 0x5CU);
    }

    md5_init(&ctx->inner);
    md5_update(&ctx->inner, ipad, HMAC_BLOCK_SIZE);
    md5_init(&ctx->outer);
    md5_update(&ctx->outer, opad, HMAC_BLOCK_SIZE);

    msv_memset(k_pad, 0, sizeof(k_pad));
    msv_memset(k_hash, 0, sizeof(k_hash));
    msv_memset(ipad, 0, sizeof(ipad));
    msv_memset(opad, 0, sizeof(opad));
}

static void hmac_md5_update(MSV_HMAC_MD5_CTX *ctx, const BYTE *data, DWORD len) {
    if (data != NULL && len > 0U) {
        md5_update(&ctx->inner, data, len);
    }
}

static void hmac_md5_final(MSV_HMAC_MD5_CTX *ctx, BYTE digest[MD5_DIGEST_LEN]) {
    BYTE inner_hash[MD5_DIGEST_LEN];
    md5_final(&ctx->inner, inner_hash);
    md5_update(&ctx->outer, inner_hash, MD5_DIGEST_LEN);
    md5_final(&ctx->outer, digest);
    msv_memset(inner_hash, 0, sizeof(inner_hash));
    msv_memset(ctx, 0, sizeof(*ctx));
}

WASM_EXPORT void MsvHmacMD5(
    const BYTE *key,
    DWORD key_len,
    const BYTE *msg,
    DWORD msg_len,
    BYTE digest[MD5_DIGEST_LEN]
) {
    MSV_HMAC_MD5_CTX ctx;
    if (digest == NULL) {
        return;
    }
    hmac_md5_init(&ctx, key, key_len);
    hmac_md5_update(&ctx, msg, msg_len);
    hmac_md5_final(&ctx, digest);
}

/* ---- NT OWF Password & NTLMv1/v2 helpers (nlmain.c) ---- */

WASM_EXPORT NTSTATUS MsvNtOwfPasswordUtf16(
    const BYTE *pw_utf16le,
    DWORD pw_byte_len,
    BYTE nt_owf[MSV1_0_OWF_PASSWORD_LENGTH]
) {
    if (nt_owf == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((pw_byte_len & 1U) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    MsvMD4(pw_utf16le, pw_byte_len, nt_owf);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS MsvNtOwfPasswordAscii(
    const BYTE *pw_ascii,
    DWORD pw_len,
    BYTE nt_owf[MSV1_0_OWF_PASSWORD_LENGTH]
) {
    MSV_MD4_CTX ctx;
    BYTE pair[2];
    DWORD i;

    if (nt_owf == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    md4_init(&ctx);
    if (pw_ascii != NULL) {
        for (i = 0U; i < pw_len; i++) {
            pair[0] = pw_ascii[i];
            pair[1] = 0U;
            md4_update(&ctx, pair, 2U);
        }
    }
    md4_final(&ctx, nt_owf);
    return STATUS_SUCCESS;
}

/*
 * MsvpCalculateNtlm2Challenge (nlmain.c:6008)
 * Challenge = MD5(ChallengeToClient || ChallengeFromClient)[0..7]
 */
WASM_EXPORT void MsvpCalculateNtlm2Challenge(
    const BYTE challenge_to_client[MSV1_0_CHALLENGE_LENGTH],
    const BYTE challenge_from_client[MSV1_0_CHALLENGE_LENGTH],
    BYTE out_challenge[MSV1_0_CHALLENGE_LENGTH]
) {
    MSV_MD5_CTX ctx;
    BYTE digest[MD5_DIGEST_LEN];
    if (challenge_to_client == NULL || challenge_from_client == NULL || out_challenge == NULL) {
        return;
    }
    md5_init(&ctx);
    md5_update(&ctx, challenge_to_client, MSV1_0_CHALLENGE_LENGTH);
    md5_update(&ctx, challenge_from_client, MSV1_0_CHALLENGE_LENGTH);
    md5_final(&ctx, digest);
    msv_memcpy(out_challenge, digest, MSV1_0_CHALLENGE_LENGTH);
}

/*
 * MsvpCalculateNtlm2SessionKeys (nlmain.c:6046)
 * LocalUserSessionKey = HMAC-MD5(NtUserSessionKey, ChallengeToClient || ChallengeFromClient)
 * LocalLmSessionKey   = LocalUserSessionKey[0..7]
 */
WASM_EXPORT void MsvpCalculateNtlm2SessionKeys(
    const BYTE nt_user_session_key[MSV1_0_USER_SESSION_KEY_LENGTH],
    const BYTE challenge_to_client[MSV1_0_CHALLENGE_LENGTH],
    const BYTE challenge_from_client[MSV1_0_CHALLENGE_LENGTH],
    BYTE local_user_session_key[MSV1_0_USER_SESSION_KEY_LENGTH],
    BYTE local_lm_session_key[MSV1_0_LANMAN_SESSION_KEY_LENGTH]
) {
    MSV_HMAC_MD5_CTX ctx;
    if (nt_user_session_key == NULL || challenge_to_client == NULL ||
        challenge_from_client == NULL || local_user_session_key == NULL) {
        return;
    }
    hmac_md5_init(&ctx, nt_user_session_key, MSV1_0_USER_SESSION_KEY_LENGTH);
    hmac_md5_update(&ctx, challenge_to_client, MSV1_0_CHALLENGE_LENGTH);
    hmac_md5_update(&ctx, challenge_from_client, MSV1_0_CHALLENGE_LENGTH);
    hmac_md5_final(&ctx, local_user_session_key);
    if (local_lm_session_key != NULL) {
        msv_memcpy(local_lm_session_key, local_user_session_key, MSV1_0_LANMAN_SESSION_KEY_LENGTH);
    }
}

/*
 * MsvpCalculateNtlm3Owf (nlmain.c:6087)
 * Ntlm3Owf = HMAC-MD5(NtOwfPassword, Uppercase(UserName_UTF16LE) || DomainName_UTF16LE)
 * Upcases ASCII code units ('a'..'z' -> 'A'..'Z') in UTF-16LE user name.
 */
WASM_EXPORT NTSTATUS MsvpCalculateNtlm3Owf(
    const BYTE nt_owf[MSV1_0_OWF_PASSWORD_LENGTH],
    const BYTE *user_utf16le,
    DWORD user_byte_len,
    const BYTE *domain_utf16le,
    DWORD domain_byte_len,
    BYTE ntlm3_owf[MSV1_0_NTLM3_OWF_LENGTH]
) {
    MSV_HMAC_MD5_CTX ctx;
    DWORD i;

    if (nt_owf == NULL || ntlm3_owf == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((user_byte_len & 1U) != 0U || (domain_byte_len & 1U) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }

    hmac_md5_init(&ctx, nt_owf, MSV1_0_OWF_PASSWORD_LENGTH);
    if (user_utf16le != NULL && user_byte_len > 0U) {
        for (i = 0U; i < user_byte_len; i += 2U) {
            BYTE ch[2];
            ch[0] = user_utf16le[i];
            ch[1] = user_utf16le[i + 1U];
            if (ch[1] == 0U && ch[0] >= 'a' && ch[0] <= 'z') {
                ch[0] = (BYTE)(ch[0] - ('a' - 'A'));
            }
            hmac_md5_update(&ctx, ch, 2U);
        }
    }
    if (domain_utf16le != NULL && domain_byte_len > 0U) {
        hmac_md5_update(&ctx, domain_utf16le, domain_byte_len);
    }
    hmac_md5_final(&ctx, ntlm3_owf);
    return STATUS_SUCCESS;
}

/*
 * MsvpLm3Response (nlmain.c:6134)
 * Response = HMAC-MD5(Ntlm3Owf, ServerChallenge || ClientChallenge)
 */
WASM_EXPORT NTSTATUS MsvpLm3Response(
    const BYTE nt_owf[MSV1_0_OWF_PASSWORD_LENGTH],
    const BYTE *user_utf16le,
    DWORD user_byte_len,
    const BYTE *domain_utf16le,
    DWORD domain_byte_len,
    const BYTE server_challenge[MSV1_0_CHALLENGE_LENGTH],
    const BYTE client_challenge[MSV1_0_CHALLENGE_LENGTH],
    BYTE response[MSV1_0_NTLM3_RESPONSE_LENGTH]
) {
    BYTE ntlm3_owf[MSV1_0_NTLM3_OWF_LENGTH];
    MSV_HMAC_MD5_CTX ctx;
    NTSTATUS st;

    if (server_challenge == NULL || client_challenge == NULL || response == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    st = MsvpCalculateNtlm3Owf(
        nt_owf, user_utf16le, user_byte_len, domain_utf16le, domain_byte_len, ntlm3_owf
    );
    if (st != STATUS_SUCCESS) {
        return st;
    }

    hmac_md5_init(&ctx, ntlm3_owf, MSV1_0_NTLM3_OWF_LENGTH);
    hmac_md5_update(&ctx, server_challenge, MSV1_0_CHALLENGE_LENGTH);
    hmac_md5_update(&ctx, client_challenge, MSV1_0_CHALLENGE_LENGTH);
    hmac_md5_final(&ctx, response);

    msv_memset(ntlm3_owf, 0, sizeof(ntlm3_owf));
    return STATUS_SUCCESS;
}

/*
 * MsvpNtlm3Response (nlmain.c:6188)
 * Computes NTLMv2 NTProofStr and session keys from a pre-built blob starting at RespType.
 *   NTProofStr     = HMAC-MD5(Ntlm3Owf, ServerChallenge || blob[0..blob_len])
 *   UserSessionKey = HMAC-MD5(Ntlm3Owf, NTProofStr)
 *   LmSessionKey   = UserSessionKey[0..7]
 */
WASM_EXPORT NTSTATUS MsvpNtlm3Response(
    const BYTE nt_owf[MSV1_0_OWF_PASSWORD_LENGTH],
    const BYTE *user_utf16le,
    DWORD user_byte_len,
    const BYTE *domain_utf16le,
    DWORD domain_byte_len,
    const BYTE server_challenge[MSV1_0_CHALLENGE_LENGTH],
    const BYTE *blob,
    DWORD blob_len,
    BYTE response[MSV1_0_NTLM3_RESPONSE_LENGTH],
    BYTE user_session_key[MSV1_0_USER_SESSION_KEY_LENGTH],
    BYTE lm_session_key[MSV1_0_LANMAN_SESSION_KEY_LENGTH]
) {
    BYTE ntlm3_owf[MSV1_0_NTLM3_OWF_LENGTH];
    MSV_HMAC_MD5_CTX ctx;
    NTSTATUS st;

    if (server_challenge == NULL || blob == NULL || blob_len < NTLM3_HEADER_LENGTH || response == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    st = MsvpCalculateNtlm3Owf(
        nt_owf, user_utf16le, user_byte_len, domain_utf16le, domain_byte_len, ntlm3_owf
    );
    if (st != STATUS_SUCCESS) {
        return st;
    }

    hmac_md5_init(&ctx, ntlm3_owf, MSV1_0_NTLM3_OWF_LENGTH);
    hmac_md5_update(&ctx, server_challenge, MSV1_0_CHALLENGE_LENGTH);
    hmac_md5_update(&ctx, blob, blob_len);
    hmac_md5_final(&ctx, response);

    if (user_session_key != NULL) {
        hmac_md5_init(&ctx, ntlm3_owf, MSV1_0_NTLM3_OWF_LENGTH);
        hmac_md5_update(&ctx, response, MSV1_0_NTLM3_RESPONSE_LENGTH);
        hmac_md5_final(&ctx, user_session_key);
        if (lm_session_key != NULL) {
            msv_memcpy(lm_session_key, user_session_key, MSV1_0_LANMAN_SESSION_KEY_LENGTH);
        }
    }

    msv_memset(ntlm3_owf, 0, sizeof(ntlm3_owf));
    return STATUS_SUCCESS;
}

/*
 * Builds a complete NTLMv2 NtChallengeResponse (NTProofStr || temp) matching MS-NLMP 3.3.2:
 *   RespType(1)=1, HiRespType(1)=1, Reserved1(2)=0, Reserved2(4)=0,
 *   TimeStamp(8), ClientChallenge(8), Reserved3(4)=0, TargetInfo(av_len), TrailingZ(4)=0.
 * Writes total length to *out_len if non-NULL.
 */
WASM_EXPORT NTSTATUS MsvBuildNtlmv2Response(
    const BYTE nt_owf[MSV1_0_OWF_PASSWORD_LENGTH],
    const BYTE *user_utf16le,
    DWORD user_byte_len,
    const BYTE *domain_utf16le,
    DWORD domain_byte_len,
    const BYTE server_challenge[MSV1_0_CHALLENGE_LENGTH],
    const BYTE client_challenge[MSV1_0_CHALLENGE_LENGTH],
    ULONGLONG timestamp,
    const BYTE *target_info,
    DWORD target_info_len,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_len,
    BYTE user_session_key[MSV1_0_USER_SESSION_KEY_LENGTH]
) {
    DWORD blob_len;
    DWORD total_len;
    BYTE *blob;
    NTSTATUS st;

    if (server_challenge == NULL || client_challenge == NULL || out_buf == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (target_info_len > 0U && target_info == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (target_info_len > 64000U) {
        return STATUS_INVALID_PARAMETER;
    }

    blob_len = NTLM3_HEADER_LENGTH + target_info_len + 4U;
    total_len = MSV1_0_NTLM3_RESPONSE_LENGTH + blob_len;
    if (out_cap < total_len) {
        if (out_len != NULL) {
            *out_len = total_len;
        }
        return STATUS_BUFFER_TOO_SMALL;
    }

    blob = out_buf + MSV1_0_NTLM3_RESPONSE_LENGTH;
    blob[0] = 1U; /* RespType */
    blob[1] = 1U; /* HiRespType */
    msv_write_u16_le(blob + 2, 0U); /* Reserved1 / Flags */
    msv_write_u32_le(blob + 4, 0U); /* Reserved2 / MsgWord */
    msv_write_u64_le(blob + 8, timestamp);
    msv_memcpy(blob + 16, client_challenge, MSV1_0_CHALLENGE_LENGTH);
    msv_write_u32_le(blob + 24, 0U); /* Reserved3 / AvPairsOff */
    if (target_info_len > 0U) {
        msv_memcpy(blob + NTLM3_HEADER_LENGTH, target_info, target_info_len);
    }
    msv_write_u32_le(blob + NTLM3_HEADER_LENGTH + target_info_len, 0U);

    st = MsvpNtlm3Response(
        nt_owf,
        user_utf16le, user_byte_len,
        domain_utf16le, domain_byte_len,
        server_challenge,
        blob, blob_len,
        out_buf,
        user_session_key,
        NULL
    );
    if (st != STATUS_SUCCESS) {
        return st;
    }
    if (out_len != NULL) {
        *out_len = total_len;
    }
    return STATUS_SUCCESS;
}

/* ---- AV_PAIR target info list builder/parser (nlmain.c:6363-6548) ---- */

WASM_EXPORT NTSTATUS MsvpAvlInit(BYTE *buf, DWORD buf_cap) {
    if (buf == NULL || buf_cap < 4U) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    msv_write_u16_le(buf + 0, (WORD)MsvAvEOL);
    msv_write_u16_le(buf + 2, 0U);
    return STATUS_SUCCESS;
}

WASM_EXPORT INT MsvpAvlFindOffset(const BYTE *buf, DWORD buf_len, WORD target_av_id) {
    DWORD off = 0U;
    if (buf == NULL) {
        return -1;
    }
    while (off + 4U <= buf_len) {
        WORD av_id = msv_read_u16_le(buf + off);
        WORD av_len = msv_read_u16_le(buf + off + 2U);
        if (av_id == target_av_id) {
            if (off + 4U + (DWORD)av_len <= buf_len) {
                return (INT)off;
            }
            return -1;
        }
        if (av_id == MsvAvEOL) {
            return -1;
        }
        if (av_len > buf_len - off - 4U) {
            return -1;
        }
        off += 4U + (DWORD)av_len;
    }
    return -1;
}

WASM_EXPORT DWORD MsvpAvlLen(const BYTE *buf, DWORD buf_cap) {
    INT eol_off = MsvpAvlFindOffset(buf, buf_cap, (WORD)MsvAvEOL);
    if (eol_off < 0) {
        return 0U;
    }
    return (DWORD)eol_off + 4U;
}

WASM_EXPORT BOOL MsvpAvlValidate(const BYTE *buf, DWORD buf_len) {
    DWORD off = 0U;
    if (buf == NULL || buf_len < 4U) {
        return FALSE;
    }
    while (off + 4U <= buf_len) {
        WORD av_id = msv_read_u16_le(buf + off);
        WORD av_len = msv_read_u16_le(buf + off + 2U);
        if (av_id == MsvAvEOL) {
            return (av_len == 0U && off + 4U <= buf_len);
        }
        if (av_len > buf_len - off - 4U) {
            return FALSE;
        }
        off += 4U + (DWORD)av_len;
    }
    return FALSE;
}

WASM_EXPORT DWORD MsvpAvlSize(DWORD pair_count, DWORD total_value_bytes) {
    return (pair_count * 4U) + total_value_bytes + 4U;
}

WASM_EXPORT NTSTATUS MsvpAvlAdd(
    BYTE *buf,
    DWORD buf_cap,
    WORD av_id,
    const BYTE *value,
    DWORD value_len
) {
    INT eol_off;
    DWORD needed;
    DWORD pos;

    if (buf == NULL || av_id == MsvAvEOL || value_len > 0xFFFFU) {
        return STATUS_INVALID_PARAMETER;
    }
    if (value_len > 0U && value == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    eol_off = MsvpAvlFindOffset(buf, buf_cap, (WORD)MsvAvEOL);
    if (eol_off < 0) {
        return STATUS_INVALID_PARAMETER;
    }
    pos = (DWORD)eol_off;
    /* Need space for new pair header(4) + value(value_len) + EOL(4) */
    if (value_len + 8U > buf_cap - pos) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    needed = pos + 4U + value_len;

    msv_write_u16_le(buf + pos, av_id);
    msv_write_u16_le(buf + pos + 2U, (WORD)value_len);
    if (value_len > 0U) {
        msv_memcpy(buf + pos + 4U, value, value_len);
    }
    msv_write_u16_le(buf + needed, (WORD)MsvAvEOL);
    msv_write_u16_le(buf + needed + 2U, 0U);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS MsvpAvlAddAsciiAsUnicode(
    BYTE *buf,
    DWORD buf_cap,
    WORD av_id,
    const BYTE *ascii,
    DWORD ascii_len
) {
    INT eol_off;
    DWORD pos;
    DWORD value_len;
    DWORD i;

    if (buf == NULL || av_id == MsvAvEOL || ascii_len > 0x7FFFU) {
        return STATUS_INVALID_PARAMETER;
    }
    if (ascii_len > 0U && ascii == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    eol_off = MsvpAvlFindOffset(buf, buf_cap, (WORD)MsvAvEOL);
    if (eol_off < 0) {
        return STATUS_INVALID_PARAMETER;
    }
    pos = (DWORD)eol_off;
    value_len = ascii_len * 2U;
    if (value_len + 8U > buf_cap - pos) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    msv_write_u16_le(buf + pos, av_id);
    msv_write_u16_le(buf + pos + 2U, (WORD)value_len);
    for (i = 0U; i < ascii_len; i++) {
        buf[pos + 4U + i * 2U] = ascii[i];
        buf[pos + 4U + i * 2U + 1U] = 0U;
    }
    msv_write_u16_le(buf + pos + 4U + value_len, (WORD)MsvAvEOL);
    msv_write_u16_le(buf + pos + 4U + value_len + 2U, 0U);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS MsvpAvlGetValue(
    const BYTE *buf,
    DWORD buf_len,
    WORD av_id,
    DWORD *out_offset,
    DWORD *out_len
) {
    INT off = MsvpAvlFindOffset(buf, buf_len, av_id);
    if (off < 0) {
        return STATUS_NOT_FOUND;
    }
    if (out_offset != NULL) {
        *out_offset = (DWORD)off + 4U;
    }
    if (out_len != NULL) {
        *out_len = (DWORD)msv_read_u16_le(buf + (DWORD)off + 2U);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS MsvpAvlToFlag(
    const BYTE *buf,
    DWORD buf_len,
    WORD av_id,
    DWORD *out_flag
) {
    DWORD val_off = 0U;
    DWORD val_len = 0U;
    NTSTATUS st;

    if (out_flag == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_flag = 0U;
    st = MsvpAvlGetValue(buf, buf_len, av_id, &val_off, &val_len);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    if (val_len != 4U) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_flag = msv_read_u32_le(buf + val_off);
    return STATUS_SUCCESS;
}

/* ---- Context & message framing (context.cxx, ctxtsrv.cxx) ---- */

/*
 * SspContextGetMessage (context.cxx:350)
 * Validates NTLMSSP signature and message type without heap allocation.
 */
WASM_EXPORT NTSTATUS SspValidateMessageHeader(
    const BYTE *msg,
    DWORD msg_len,
    DWORD expected_type
) {
    DWORD actual_type;
    if (msg == NULL || msg_len < 12U || msg_len > NTLMSSP_MAX_TOKEN_SIZE) {
        return SEC_E_INVALID_TOKEN;
    }
    if (msv_memcmp(msg, g_ntlmssp_sig, NTLMSSP_SIGNATURE_LEN) != 0) {
        return SEC_E_INVALID_TOKEN;
    }
    actual_type = msv_read_u32_le(msg + 8U);
    if (expected_type != 0U && actual_type != expected_type) {
        return SEC_E_INVALID_TOKEN;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT DWORD MsvGetMessageType(const BYTE *msg, DWORD msg_len) {
    if (SspValidateMessageHeader(msg, msg_len, 0U) != STATUS_SUCCESS) {
        return NtLmUnknown;
    }
    return msv_read_u32_le(msg + 8U);
}

/*
 * SspConvertRelativeToAbsolute (context.cxx:570)
 * Overflow-safe bounds check for STRING32 descriptors inside an NTLMSSP message.
 */
WASM_EXPORT BOOL SspValidateString32(
    DWORD msg_len,
    WORD str_len,
    DWORD str_offset,
    BOOL align_to_wchar,
    BOOL allow_null
) {
    if (allow_null && str_len == 0U) {
        return TRUE;
    }
    if (str_offset >= msg_len || (DWORD)str_len > msg_len - str_offset) {
        return FALSE;
    }
    if (align_to_wchar) {
        if ((str_offset & 1U) != 0U || (str_len & 1U) != 0U) {
            return FALSE;
        }
    }
    return TRUE;
}

/*
 * SsprCheckMinimumSecurity (context.cxx:920)
 */
WASM_EXPORT BOOL SsprCheckMinimumSecurity(DWORD negotiate_flags, DWORD minimum_security_flags) {
    DWORD eff_flags = minimum_security_flags;

    if ((negotiate_flags & NTLMSSP_NEGOTIATE_SIGN) == 0U) {
        eff_flags &= ~NTLMSSP_NEGOTIATE_SIGN;
    }
    if ((negotiate_flags & NTLMSSP_NEGOTIATE_SEAL) == 0U) {
        eff_flags &= ~NTLMSSP_NEGOTIATE_SEAL;
    }

    if ((negotiate_flags & (NTLMSSP_NEGOTIATE_SIGN | NTLMSSP_NEGOTIATE_SEAL)) == 0U) {
        eff_flags &= ~(NTLMSSP_NEGOTIATE_128 | NTLMSSP_NEGOTIATE_56 | NTLMSSP_NEGOTIATE_KEY_EXCH);
    } else if ((negotiate_flags & NTLMSSP_NEGOTIATE_SEAL) == 0U) {
        eff_flags &= ~NTLMSSP_NEGOTIATE_KEY_EXCH;
    }

    return ((negotiate_flags & eff_flags) == eff_flags) ? TRUE : FALSE;
}

/*
 * Server-side NegotiateFlags selection matching ctxtsrv.cxx:322-435.
 */
WASM_EXPORT DWORD MsvNegotiateFlags(DWORD client_flags, DWORD allow_128_bit, DWORD has_target_info) {
    DWORD key_strength = NTLMSSP_NEGOTIATE_56;
    DWORD out = 0U;

    if (allow_128_bit) {
        key_strength |= NTLMSSP_NEGOTIATE_128;
    }

    if ((client_flags & NTLMSSP_NEGOTIATE_NETWARE) != 0U &&
        (client_flags & NTLMSSP_NEGOTIATE_NTLM) == 0U &&
        (client_flags & NTLMSSP_NEGOTIATE_NTLM2) == 0U) {
        out |= NTLMSSP_NEGOTIATE_NETWARE;
    } else if ((client_flags & NTLMSSP_NEGOTIATE_NTLM) != 0U ||
               (client_flags & NTLMSSP_NEGOTIATE_NTLM2) != 0U) {
        out |= NTLMSSP_NEGOTIATE_NTLM;
    }

    if ((client_flags & NTLMSSP_NEGOTIATE_NTLM2) != 0U) {
        out |= NTLMSSP_NEGOTIATE_NTLM2;
    } else if ((client_flags & NTLMSSP_NEGOTIATE_LM_KEY) != 0U) {
        out |= NTLMSSP_NEGOTIATE_LM_KEY;
    }

    if ((client_flags & NTLMSSP_NEGOTIATE_ALWAYS_SIGN) != 0U) {
        out |= NTLMSSP_NEGOTIATE_ALWAYS_SIGN;
    }
    if ((client_flags & NTLMSSP_NEGOTIATE_IDENTIFY) != 0U) {
        out |= NTLMSSP_NEGOTIATE_IDENTIFY;
    }

    if ((client_flags & NTLMSSP_NEGOTIATE_UNICODE) != 0U) {
        out |= NTLMSSP_NEGOTIATE_UNICODE;
    } else if ((client_flags & NTLMSSP_NEGOTIATE_OEM) != 0U) {
        out |= NTLMSSP_NEGOTIATE_OEM;
    }

    if ((client_flags & NTLMSSP_NEGOTIATE_SIGN) != 0U) {
        out |= NTLMSSP_NEGOTIATE_SIGN;
    }
    if ((client_flags & NTLMSSP_NEGOTIATE_SEAL) != 0U) {
        out |= NTLMSSP_NEGOTIATE_SEAL;
    }
    if ((client_flags & NTLMSSP_NEGOTIATE_KEY_EXCH) != 0U) {
        out |= NTLMSSP_NEGOTIATE_KEY_EXCH;
    }
    if ((client_flags & NTLMSSP_NEGOTIATE_56) != 0U &&
        (key_strength & NTLMSSP_NEGOTIATE_56) != 0U) {
        out |= NTLMSSP_NEGOTIATE_56;
    }
    if ((client_flags & NTLMSSP_NEGOTIATE_128) != 0U &&
        (key_strength & NTLMSSP_NEGOTIATE_128) != 0U) {
        out |= NTLMSSP_NEGOTIATE_128;
    }
    if (has_target_info && (client_flags & NTLMSSP_NEGOTIATE_TARGET_INFO) != 0U) {
        out |= NTLMSSP_NEGOTIATE_TARGET_INFO;
    }
    if ((client_flags & NTLMSSP_REQUEST_TARGET) != 0U) {
        out |= NTLMSSP_REQUEST_TARGET;
    }

    return out;
}

/* ---- Type 1: NEGOTIATE_MESSAGE build/parse ---- */

WASM_EXPORT NTSTATUS MsvBuildNegotiateMessage(
    DWORD flags,
    const BYTE *domain_oem,
    DWORD domain_len,
    const BYTE *workstation_oem,
    DWORD workstation_len,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD hdr_len = NEGOTIATE_SIZE;
    DWORD total_len;
    DWORD cur;

    if (out_buf == NULL || domain_len > 0xFFFFU || workstation_len > 0xFFFFU) {
        return STATUS_INVALID_PARAMETER;
    }
    if (domain_len > 0U && domain_oem == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (workstation_len > 0U && workstation_oem == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    total_len = hdr_len + domain_len + workstation_len;
    if (total_len > NTLMSSP_MAX_TOKEN_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (out_cap < total_len) {
        if (out_len != NULL) {
            *out_len = total_len;
        }
        return SEC_E_BUFFER_TOO_SMALL;
    }

    msv_memset(out_buf, 0, total_len);
    msv_memcpy(out_buf, g_ntlmssp_sig, NTLMSSP_SIGNATURE_LEN);
    msv_write_u32_le(out_buf + 8U, NtLmNegotiate);

    if (domain_len > 0U) {
        flags |= NTLMSSP_NEGOTIATE_OEM_DOMAIN_SUPPLIED;
    }
    if (workstation_len > 0U) {
        flags |= NTLMSSP_NEGOTIATE_OEM_WORKSTATION_SUPPLIED;
    }
    msv_write_u32_le(out_buf + 12U, flags);

    cur = hdr_len;
    if (domain_len > 0U) {
        msv_write_str32(out_buf + 16U, (WORD)domain_len, (WORD)domain_len, cur);
        msv_memcpy(out_buf + cur, domain_oem, domain_len);
        cur += domain_len;
    }
    if (workstation_len > 0U) {
        msv_write_str32(out_buf + 24U, (WORD)workstation_len, (WORD)workstation_len, cur);
        msv_memcpy(out_buf + cur, workstation_oem, workstation_len);
        cur += workstation_len;
    }

    if (out_len != NULL) {
        *out_len = cur;
    }
    return STATUS_SUCCESS;
}

/*
 * Parsed descriptor output layout (DWORD array):
 *   Negotiate:    [0]=flags, [1]=dom_off, [2]=dom_len, [3]=ws_off, [4]=ws_len
 *   Challenge:    [0]=flags, [1]=target_off, [2]=target_len, [3]=info_off, [4]=info_len,
 *                 [5]=chal_lo, [6]=chal_hi
 *   Authenticate: [0]=flags,
 *                 [1]=lm_off, [2]=lm_len,
 *                 [3]=nt_off, [4]=nt_len,
 *                 [5]=dom_off, [6]=dom_len,
 *                 [7]=user_off, [8]=user_len,
 *                 [9]=ws_off, [10]=ws_len,
 *                 [11]=key_off, [12]=key_len
 */

WASM_EXPORT NTSTATUS MsvParseNegotiateMessage(
    const BYTE *msg,
    DWORD msg_len,
    DWORD out_fields[5]
) {
    NTSTATUS st;
    DWORD flags;
    WORD dom_len = 0U, dom_max = 0U;
    DWORD dom_off = 0U;
    WORD ws_len = 0U, ws_max = 0U;
    DWORD ws_off = 0U;

    if (out_fields == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    st = SspValidateMessageHeader(msg, msg_len, NtLmNegotiate);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    if (msg_len < OLD_NEGOTIATE_SIZE) {
        return SEC_E_INVALID_TOKEN;
    }

    flags = msv_read_u32_le(msg + 12U);
    if (msg_len >= NEGOTIATE_SIZE) {
        msv_read_str32(msg + 16U, &dom_len, &dom_max, &dom_off);
        msv_read_str32(msg + 24U, &ws_len, &ws_max, &ws_off);
        if (!SspValidateString32(msg_len, dom_len, dom_off, FALSE, TRUE)) {
            return SEC_E_INVALID_TOKEN;
        }
        if (!SspValidateString32(msg_len, ws_len, ws_off, FALSE, TRUE)) {
            return SEC_E_INVALID_TOKEN;
        }
    }

    out_fields[0] = flags;
    out_fields[1] = dom_off;
    out_fields[2] = (DWORD)dom_len;
    out_fields[3] = ws_off;
    out_fields[4] = (DWORD)ws_len;
    return STATUS_SUCCESS;
}

/* ---- Type 2: CHALLENGE_MESSAGE build/parse ---- */

WASM_EXPORT NTSTATUS MsvBuildChallengeMessage(
    DWORD flags,
    const BYTE server_challenge[MSV1_0_CHALLENGE_LENGTH],
    const BYTE *target_name,
    DWORD target_name_len,
    const BYTE *target_info,
    DWORD target_info_len,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD hdr_len = CHALLENGE_SIZE;
    DWORD total_len;
    DWORD cur;

    if (server_challenge == NULL || out_buf == NULL ||
        target_name_len > 0xFFFFU || target_info_len > 0xFFFFU) {
        return STATUS_INVALID_PARAMETER;
    }
    if (target_name_len > 0U && target_name == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (target_info_len > 0U && target_info == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    total_len = hdr_len + target_name_len + target_info_len;
    if (total_len > NTLMSSP_MAX_TOKEN_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (out_cap < total_len) {
        if (out_len != NULL) {
            *out_len = total_len;
        }
        return SEC_E_BUFFER_TOO_SMALL;
    }

    msv_memset(out_buf, 0, total_len);
    msv_memcpy(out_buf, g_ntlmssp_sig, NTLMSSP_SIGNATURE_LEN);
    msv_write_u32_le(out_buf + 8U, NtLmChallenge);
    if (target_info_len > 0U) {
        flags |= NTLMSSP_NEGOTIATE_TARGET_INFO;
    }
    msv_write_u32_le(out_buf + 20U, flags);
    msv_memcpy(out_buf + 24U, server_challenge, MSV1_0_CHALLENGE_LENGTH);

    cur = hdr_len;
    if (target_name_len > 0U) {
        msv_write_str32(out_buf + 12U, (WORD)target_name_len, (WORD)target_name_len, cur);
        msv_memcpy(out_buf + cur, target_name, target_name_len);
        cur += target_name_len;
    }
    if (target_info_len > 0U) {
        msv_write_str32(out_buf + 40U, (WORD)target_info_len, (WORD)target_info_len, cur);
        msv_memcpy(out_buf + cur, target_info, target_info_len);
        cur += target_info_len;
    }

    if (out_len != NULL) {
        *out_len = cur;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS MsvParseChallengeMessage(
    const BYTE *msg,
    DWORD msg_len,
    DWORD out_fields[7]
) {
    NTSTATUS st;
    DWORD flags;
    BOOL unicode;
    WORD tgt_len = 0U, tgt_max = 0U;
    DWORD tgt_off = 0U;
    WORD info_len = 0U, info_max = 0U;
    DWORD info_off = 0U;

    if (out_fields == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    st = SspValidateMessageHeader(msg, msg_len, NtLmChallenge);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    if (msg_len < OLD_CHALLENGE_SIZE) {
        return SEC_E_INVALID_TOKEN;
    }

    flags = msv_read_u32_le(msg + 20U);
    unicode = (flags & NTLMSSP_NEGOTIATE_UNICODE) != 0U;
    msv_read_str32(msg + 12U, &tgt_len, &tgt_max, &tgt_off);
    if (!SspValidateString32(msg_len, tgt_len, tgt_off, unicode, TRUE)) {
        return SEC_E_INVALID_TOKEN;
    }

    if (msg_len >= CHALLENGE_SIZE) {
        msv_read_str32(msg + 40U, &info_len, &info_max, &info_off);
        if (!SspValidateString32(msg_len, info_len, info_off, FALSE, TRUE)) {
            return SEC_E_INVALID_TOKEN;
        }
        if (info_len > 0U && !MsvpAvlValidate(msg + info_off, (DWORD)info_len)) {
            return SEC_E_INVALID_TOKEN;
        }
    }

    out_fields[0] = flags;
    out_fields[1] = tgt_off;
    out_fields[2] = (DWORD)tgt_len;
    out_fields[3] = info_off;
    out_fields[4] = (DWORD)info_len;
    out_fields[5] = msv_read_u32_le(msg + 24U);
    out_fields[6] = msv_read_u32_le(msg + 28U);
    return STATUS_SUCCESS;
}

/* ---- Type 3: AUTHENTICATE_MESSAGE build/parse ---- */

WASM_EXPORT NTSTATUS MsvBuildAuthenticateMessage(
    DWORD flags,
    const BYTE *lm_resp,
    DWORD lm_resp_len,
    const BYTE *nt_resp,
    DWORD nt_resp_len,
    const BYTE *domain,
    DWORD domain_len,
    const BYTE *user,
    DWORD user_len,
    const BYTE *workstation,
    DWORD workstation_len,
    const BYTE *session_key,
    DWORD session_key_len,
    BYTE *out_buf,
    DWORD out_cap,
    DWORD *out_len
) {
    DWORD hdr_len = AUTHENTICATE_SIZE;
    DWORD total_len;
    DWORD cur;

    if (out_buf == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (lm_resp_len > 0xFFFFU || nt_resp_len > 0xFFFFU ||
        domain_len > 0xFFFFU || user_len > 0xFFFFU ||
        workstation_len > 0xFFFFU || session_key_len > 0xFFFFU) {
        return STATUS_INVALID_PARAMETER;
    }
    if ((lm_resp_len > 0U && lm_resp == NULL) ||
        (nt_resp_len > 0U && nt_resp == NULL) ||
        (domain_len > 0U && domain == NULL) ||
        (user_len > 0U && user == NULL) ||
        (workstation_len > 0U && workstation == NULL) ||
        (session_key_len > 0U && session_key == NULL)) {
        return STATUS_INVALID_PARAMETER;
    }

    total_len = hdr_len + lm_resp_len + nt_resp_len +
                domain_len + user_len + workstation_len + session_key_len;
    if (total_len > NTLMSSP_MAX_TOKEN_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    if (out_cap < total_len) {
        if (out_len != NULL) {
            *out_len = total_len;
        }
        return SEC_E_BUFFER_TOO_SMALL;
    }

    msv_memset(out_buf, 0, total_len);
    msv_memcpy(out_buf, g_ntlmssp_sig, NTLMSSP_SIGNATURE_LEN);
    msv_write_u32_le(out_buf + 8U, NtLmAuthenticate);
    msv_write_u32_le(out_buf + 60U, flags);

    cur = hdr_len;

    if (domain_len > 0U) {
        msv_write_str32(out_buf + 28U, (WORD)domain_len, (WORD)domain_len, cur);
        msv_memcpy(out_buf + cur, domain, domain_len);
        cur += domain_len;
    }
    if (user_len > 0U) {
        msv_write_str32(out_buf + 36U, (WORD)user_len, (WORD)user_len, cur);
        msv_memcpy(out_buf + cur, user, user_len);
        cur += user_len;
    }
    if (workstation_len > 0U) {
        msv_write_str32(out_buf + 44U, (WORD)workstation_len, (WORD)workstation_len, cur);
        msv_memcpy(out_buf + cur, workstation, workstation_len);
        cur += workstation_len;
    }
    if (lm_resp_len > 0U) {
        msv_write_str32(out_buf + 12U, (WORD)lm_resp_len, (WORD)lm_resp_len, cur);
        msv_memcpy(out_buf + cur, lm_resp, lm_resp_len);
        cur += lm_resp_len;
    }
    if (nt_resp_len > 0U) {
        msv_write_str32(out_buf + 20U, (WORD)nt_resp_len, (WORD)nt_resp_len, cur);
        msv_memcpy(out_buf + cur, nt_resp, nt_resp_len);
        cur += nt_resp_len;
    }
    if (session_key_len > 0U) {
        msv_write_str32(out_buf + 52U, (WORD)session_key_len, (WORD)session_key_len, cur);
        msv_memcpy(out_buf + cur, session_key, session_key_len);
        cur += session_key_len;
    }

    if (out_len != NULL) {
        *out_len = cur;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS MsvParseAuthenticateMessage(
    const BYTE *msg,
    DWORD msg_len,
    DWORD out_fields[13]
) {
    NTSTATUS st;
    DWORD flags = 0U;
    BOOL unicode;
    WORD lm_len = 0U, lm_max = 0U;
    WORD nt_len = 0U, nt_max = 0U;
    WORD dom_len = 0U, dom_max = 0U;
    WORD user_len = 0U, user_max = 0U;
    WORD ws_len = 0U, ws_max = 0U;
    WORD key_len = 0U, key_max = 0U;
    DWORD lm_off = 0U, nt_off = 0U, dom_off = 0U;
    DWORD user_off = 0U, ws_off = 0U, key_off = 0U;

    if (out_fields == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    st = SspValidateMessageHeader(msg, msg_len, NtLmAuthenticate);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    if (msg_len < OLD_AUTHENTICATE_SIZE) {
        return SEC_E_INVALID_TOKEN;
    }

    if (msg_len >= AUTHENTICATE_SIZE) {
        flags = msv_read_u32_le(msg + 60U);
        msv_read_str32(msg + 52U, &key_len, &key_max, &key_off);
    }
    unicode = (flags & NTLMSSP_NEGOTIATE_UNICODE) != 0U;

    msv_read_str32(msg + 12U, &lm_len, &lm_max, &lm_off);
    msv_read_str32(msg + 20U, &nt_len, &nt_max, &nt_off);
    msv_read_str32(msg + 28U, &dom_len, &dom_max, &dom_off);
    msv_read_str32(msg + 36U, &user_len, &user_max, &user_off);
    msv_read_str32(msg + 44U, &ws_len, &ws_max, &ws_off);

    if (!SspValidateString32(msg_len, lm_len, lm_off, FALSE, TRUE) ||
        !SspValidateString32(msg_len, nt_len, nt_off, FALSE, TRUE) ||
        !SspValidateString32(msg_len, dom_len, dom_off, unicode, TRUE) ||
        !SspValidateString32(msg_len, user_len, user_off, unicode, TRUE) ||
        !SspValidateString32(msg_len, ws_len, ws_off, unicode, TRUE) ||
        !SspValidateString32(msg_len, key_len, key_off, FALSE, TRUE)) {
        return SEC_E_INVALID_TOKEN;
    }

    out_fields[0]  = flags;
    out_fields[1]  = lm_off;
    out_fields[2]  = (DWORD)lm_len;
    out_fields[3]  = nt_off;
    out_fields[4]  = (DWORD)nt_len;
    out_fields[5]  = dom_off;
    out_fields[6]  = (DWORD)dom_len;
    out_fields[7]  = user_off;
    out_fields[8]  = (DWORD)user_len;
    out_fields[9]  = ws_off;
    out_fields[10] = (DWORD)ws_len;
    out_fields[11] = key_off;
    out_fields[12] = (DWORD)key_len;
    return STATUS_SUCCESS;
}

/* ---- NTLMv2 signature helper (MS-NLMP 3.4.4.1 / ntlmsp.h) ---- */

WASM_EXPORT NTSTATUS MsvMakeMessageSignature(
    const BYTE signing_key[16],
    const BYTE *message,
    DWORD message_len,
    DWORD seq_num,
    BYTE out_sig[NTLMSSP_MESSAGE_SIGNATURE_SIZE]
) {
    MSV_HMAC_MD5_CTX ctx;
    BYTE seq_le[4];
    BYTE mac[MD5_DIGEST_LEN];

    if (signing_key == NULL || out_sig == NULL) {
        return STATUS_INVALID_PARAMETER;
    }
    if (message_len > 0U && message == NULL) {
        return STATUS_INVALID_PARAMETER;
    }

    msv_write_u32_le(seq_le, seq_num);
    hmac_md5_init(&ctx, signing_key, 16U);
    hmac_md5_update(&ctx, seq_le, 4U);
    if (message_len > 0U) {
        hmac_md5_update(&ctx, message, message_len);
    }
    hmac_md5_final(&ctx, mac);

    msv_write_u32_le(out_sig + 0U, NTLM_SIGN_VERSION);
    msv_memcpy(out_sig + 4U, mac, 8U);
    msv_write_u32_le(out_sig + 12U, seq_num);
    return STATUS_SUCCESS;
}
