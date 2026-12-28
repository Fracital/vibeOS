/*
 * NT 5.1 (Windows XP SP1) mspatcha.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mspatch/api/patchapi.h:
 *       PATCH_OPTION_*, PATCH_SYMBOL_*, APPLY_OPTION_*, ERROR_PATCH_* codes,
 *       PATCH_IGNORE_RANGE, PATCH_RETAIN_RANGE structures
 *   - base/mspatch/api/patchprv.h:
 *       PATCH_SIGNATURE ('PA19'), PATCH_OPTION_EXTENDED_OPTIONS,
 *       PATCH_TRANSFORM_* flags, RIFT_ENTRY, HEADER_OLD_FILE_INFO,
 *       PATCH_HEADER_INFO
 *   - base/mspatch/api/misc.h, misc.c:
 *       gCrcTable32[256], Crc32, SafeCompleteCrc32, DwordToHexString,
 *       HashToHexString, HashName, HashNameCaseInsensitive,
 *       UlongTimeToFileTime, FileTimeToUlongTime
 *   - base/mspatch/api/md5.h, md5.c:
 *       InitMD5, UpdateMD5_64ByteChunk, FinalizeMD5, ComputeCompleteMD5
 *   - base/mspatch/api/patchlzx.h, patchlzx.c:
 *       LzxWindowSize, LzxInsertSize, EstimateLzxCompressionMemoryRequirement,
 *       EstimateLzxDecompressionMemoryRequirement
 *   - base/mspatch/api/patchapi.c:
 *       PatchVersion, VariableLengthUnsignedEncode/Decode,
 *       VariableLengthSignedEncode/Decode, DecodePatchHeader,
 *       EncodePatchHeader, GetFilePatchSignatureA/W buffer digest logic,
 *       TestApply/ApplyPatch buffer verification and retain/ignore handling
 *   - base/mspatch/api/mspatcha/mspatcha.def:
 *       mspatcha.dll export contract
 *
 * Note: NT 5.1 base/mspatch/api/ has no separate patchraw.c, crc32.c, or
 * apply.c; CRC32 lives in misc.c, header/apply/signature logic lives in
 * patchapi.c, and LZX window sizing lives in patchlzx.c.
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
typedef char          CHAR;
typedef uint16_t      USHORT;
typedef uint16_t      WORD;
typedef uint16_t      WCHAR;
typedef int32_t       INT;
typedef int32_t       LONG;
typedef uint32_t      ULONG;
typedef uint32_t      DWORD;
typedef uint64_t      ULONGLONG;
typedef char *        LPSTR;
typedef const char *  LPCSTR;
typedef WCHAR *       LPWSTR;
typedef const WCHAR * LPCWSTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Utility macros (misc.h) ---- */

#define ROUNDUP2(x, n) ((((ULONG)(x)) + (((ULONG)(n)) - 1U)) & ~(((ULONG)(n)) - 1U))
#define MIN(a, b)      (((a) < (b)) ? (a) : (b))

/* ---- Standard Win32 error codes ---- */

#define ERROR_SUCCESS              0x00000000U
#define ERROR_INVALID_PARAMETER    0x00000057U
#define ERROR_INSUFFICIENT_BUFFER  0x0000007AU
#define ERROR_OUTOFMEMORY          0x0000000EU
#define ERROR_CANCELLED            0x000004C7U
#define ERROR_EXTENDED_ERROR       0x000004B8U

/* ---- Patch option flags (patchapi.h) ---- */

#define PATCH_OPTION_USE_BEST           0x00000000U
#define PATCH_OPTION_USE_LZX_A          0x00000001U
#define PATCH_OPTION_USE_LZX_B          0x00000002U
#define PATCH_OPTION_USE_LZX_BEST       0x00000003U
#define PATCH_OPTION_USE_LZX_LARGE      0x00000004U

#define PATCH_OPTION_NO_BINDFIX         0x00010000U
#define PATCH_OPTION_NO_LOCKFIX         0x00020000U
#define PATCH_OPTION_NO_REBASE          0x00040000U
#define PATCH_OPTION_FAIL_IF_SAME_FILE  0x00080000U
#define PATCH_OPTION_FAIL_IF_BIGGER     0x00100000U
#define PATCH_OPTION_NO_CHECKSUM        0x00200000U
#define PATCH_OPTION_NO_RESTIMEFIX      0x00400000U
#define PATCH_OPTION_NO_TIMESTAMP       0x00800000U
#define PATCH_OPTION_SIGNATURE_MD5      0x01000000U
#define PATCH_OPTION_RESERVED1          0x80000000U

#define PATCH_OPTION_VALID_FLAGS        0x80FF0007U
#define PATCH_OPTION_EXTENDED_OPTIONS   PATCH_OPTION_RESERVED1

#define PATCH_SYMBOL_NO_IMAGEHLP        0x00000001U
#define PATCH_SYMBOL_NO_FAILURES        0x00000002U
#define PATCH_SYMBOL_UNDECORATED_TOO    0x00000004U
#define PATCH_SYMBOL_RESERVED1          0x80000000U

/* ---- Apply option flags (patchapi.h) ---- */

#define APPLY_OPTION_FAIL_IF_EXACT      0x00000001U
#define APPLY_OPTION_FAIL_IF_CLOSE      0x00000002U
#define APPLY_OPTION_TEST_ONLY          0x00000004U
#define APPLY_OPTION_VALID_FLAGS        0x00000007U

/* ---- Extended transform flags (patchprv.h) ---- */

#define PATCH_TRANSFORM_NO_RELOCS       0x00000001U
#define PATCH_TRANSFORM_NO_IMPORTS      0x00000002U
#define PATCH_TRANSFORM_NO_EXPORTS      0x00000004U
#define PATCH_TRANSFORM_NO_RELJMPS      0x00000008U
#define PATCH_TRANSFORM_NO_RELCALLS     0x00000010U
#define PATCH_TRANSFORM_NO_RESOURCE     0x00000020U

/* ---- Patch API error codes (patchapi.h) ---- */

#define ERROR_PATCH_ENCODE_FAILURE          0xC00E3101U
#define ERROR_PATCH_INVALID_OPTIONS         0xC00E3102U
#define ERROR_PATCH_SAME_FILE               0xC00E3103U
#define ERROR_PATCH_RETAIN_RANGES_DIFFER    0xC00E3104U
#define ERROR_PATCH_BIGGER_THAN_COMPRESSED  0xC00E3105U
#define ERROR_PATCH_IMAGEHLP_FAILURE        0xC00E3106U

#define ERROR_PATCH_DECODE_FAILURE          0xC00E4101U
#define ERROR_PATCH_CORRUPT                 0xC00E4102U
#define ERROR_PATCH_NEWER_FORMAT            0xC00E4103U
#define ERROR_PATCH_WRONG_FILE              0xC00E4104U
#define ERROR_PATCH_NOT_NECESSARY           0xC00E4105U
#define ERROR_PATCH_NOT_AVAILABLE           0xC00E4106U

/* ---- Patch signatures (patchprv.h + PA30 version check) ---- */

#define PATCH_SIGNATURE_PA19            0x39314150U /* "PA19" little-endian */
#define PATCH_SIGNATURE_PA30            0x30334150U /* "PA30" little-endian */
#define PATCH_SIGNATURE                 PATCH_SIGNATURE_PA19

/* ---- LZX sizing constants (patchlzx.h / patchlzx.c) ---- */

#define LZX_BLOCKSIZE                   0x8000U     /* 32 KiB */
#define LZX_MINWINDOW                   0x20000U    /* 128 KiB */
#define LZX_MAXWINDOW_8                 (8U * 1024U * 1024U)
#define LZX_MAXWINDOW_32                (32U * 1024U * 1024U)

/* ---- FILETIME conversion constants (misc.h) ---- */

#define FILETIME_UNITS_PER_SECOND       10000000ULL
#define FILETIME_TO_ULONG_OFFSET        11644473600ULL

/* ---- Raw delta stream opcodes (freestanding delta engine) ---- */

#define RAW_DELTA_MAGIC                 0x5244504DU /* "MPDR" little-endian */
#define RAW_OP_END                      ((BYTE)0x00U)
#define RAW_OP_INSERT                   ((BYTE)0x01U)
#define RAW_OP_COPY                     ((BYTE)0x02U)
#define RAW_OP_RLE                      ((BYTE)0x03U)
#define RAW_OP_XOR_DELTA                ((BYTE)0x04U)

/* ---- Static pool capacities ---- */

#define MAX_OLD_FILES                   16U
#define MAX_IGNORE_RANGES               64U
#define MAX_RETAIN_RANGES               64U
#define MAX_RIFT_ENTRIES                256U
#define SCRATCH_BUF_SIZE                (128U * 1024U)

/* ---- Structures (patchapi.h / patchprv.h / md5.h) ---- */

typedef struct _PATCH_IGNORE_RANGE {
    ULONG OffsetInOldFile;
    ULONG LengthInBytes;
} PATCH_IGNORE_RANGE;

typedef struct _PATCH_RETAIN_RANGE {
    ULONG OffsetInOldFile;
    ULONG LengthInBytes;
    ULONG OffsetInNewFile;
} PATCH_RETAIN_RANGE;

typedef struct _RIFT_ENTRY {
    ULONG OldFileRva;
    ULONG NewFileRva;
} RIFT_ENTRY;

typedef struct _HEADER_OLD_FILE_INFO {
    ULONG OldFileSize;
    ULONG OldFileCrc;
    ULONG PatchDataSize;
    ULONG IgnoreRangeCount;
    ULONG IgnoreRangeStart;
    ULONG RetainRangeCount;
    ULONG RetainRangeStart;
    ULONG RiftEntryCount;
    ULONG RiftEntryStart;
} HEADER_OLD_FILE_INFO;

typedef struct _PATCH_HEADER_INFO {
    ULONG Signature;
    ULONG OptionFlags;
    ULONG ExtendedOptionFlags;
    ULONG NewFileCoffBase;
    ULONG NewFileCoffTime;
    ULONG NewFileResTime;
    ULONG NewFileTime;
    ULONG NewFileSize;
    ULONG NewFileCrc;
    ULONG OldFileCount;
    ULONG HeaderActualSize;
    HEADER_OLD_FILE_INFO OldFiles[MAX_OLD_FILES];
} PATCH_HEADER_INFO;

typedef struct _MD5_HASH {
    union {
        ULONG Word32[4];
        BYTE  Byte[16];
    } u;
} MD5_HASH;

/* ---- Global static state (zero heap) ---- */

static DWORD g_last_error = ERROR_SUCCESS;

static PATCH_HEADER_INFO  g_header;
static PATCH_IGNORE_RANGE g_ignore_pool[MAX_IGNORE_RANGES];
static PATCH_RETAIN_RANGE g_retain_pool[MAX_RETAIN_RANGES];
static RIFT_ENTRY         g_rift_pool[MAX_RIFT_ENTRIES];
static ULONG              g_ignore_used = 0;
static ULONG              g_retain_used = 0;
static ULONG              g_rift_used = 0;

static BYTE g_scratch_buf[SCRATCH_BUF_SIZE];

/* ---- Exact NT 5.1 CRC-32 table (base/mspatch/api/misc.c) ---- */

static const ULONG gCrcTable32[256] = {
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

/* ---- Freestanding memory helpers ---- */

static void mp_memset(void *dst, BYTE val, ULONG count) {
    BYTE *d = (BYTE *)dst;
    while (count--) {
        *d++ = val;
    }
}

static void mp_memcpy(void *dst, const void *src, ULONG count) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    while (count--) {
        *d++ = *s++;
    }
}

static ULONG mp_strlen(const CHAR *s) {
    ULONG n = 0;
    if (!s) {
        return 0;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static ULONG read_le32(const BYTE *p) {
    return ((ULONG)p[0]) |
           ((ULONG)p[1] << 8) |
           ((ULONG)p[2] << 16) |
           ((ULONG)p[3] << 24);
}

static USHORT read_le16(const BYTE *p) {
    return (USHORT)(((ULONG)p[0]) | ((ULONG)p[1] << 8));
}

static void write_le32(BYTE *p, ULONG v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
    p[2] = (BYTE)((v >> 16) & 0xFFU);
    p[3] = (BYTE)((v >> 24) & 0xFFU);
}

static void write_le16(BYTE *p, USHORT v) {
    p[0] = (BYTE)(v & 0xFFU);
    p[1] = (BYTE)((v >> 8) & 0xFFU);
}

static ULONG mp_rotl32(ULONG x, ULONG n) {
    n &= 31U;
    if (n == 0U) {
        return x;
    }
    return (x << n) | (x >> (32U - n));
}

/* ---- State and error helpers ---- */

WASM_EXPORT void mspatcha_reset(void) {
    g_last_error = ERROR_SUCCESS;
    mp_memset(&g_header, 0, (ULONG)sizeof(g_header));
    g_ignore_used = 0;
    g_retain_used = 0;
    g_rift_used = 0;
}

WASM_EXPORT DWORD mspatcha_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT void mspatcha_set_last_error(DWORD err) {
    g_last_error = err;
}

WASM_EXPORT BYTE *mspatcha_get_scratch_ptr(void) {
    return g_scratch_buf;
}

WASM_EXPORT ULONG mspatcha_get_scratch_size(void) {
    return SCRATCH_BUF_SIZE;
}

/* ---- CRC-32 and hex formatting (base/mspatch/api/misc.c) ---- */

WASM_EXPORT ULONG Crc32(ULONG initial_crc, const BYTE *buffer, ULONG byte_count) {
    ULONG value = initial_crc;
    ULONG i;
    if (!buffer && byte_count > 0U) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return initial_crc;
    }
    for (i = 0; i < byte_count; i++) {
        value = (value >> 8) ^ gCrcTable32[(BYTE)((ULONG)buffer[i] ^ value)];
    }
    return value;
}

WASM_EXPORT ULONG mspatcha_crc32_complete(const BYTE *buffer, ULONG byte_count) {
    return Crc32(0xFFFFFFFFU, buffer, byte_count) ^ 0xFFFFFFFFU;
}

WASM_EXPORT BOOL SafeCompleteCrc32(const BYTE *buffer, ULONG byte_count, ULONG *crc_value) {
    if (!crc_value || (!buffer && byte_count > 0U)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    *crc_value = Crc32(0xFFFFFFFFU, buffer, byte_count) ^ 0xFFFFFFFFU;
    return TRUE;
}

static BYTE low_nibble_to_hex(ULONG value) {
    static const CHAR hex[] = "0123456789abcdef";
    return (BYTE)hex[value & 0x0FU];
}

WASM_EXPORT void DwordToHexString(DWORD value, BYTE *buffer) {
    ULONG i;
    if (!buffer) {
        return;
    }
    buffer[8] = 0;
    i = 8;
    do {
        buffer[--i] = low_nibble_to_hex(value);
        value >>= 4;
    } while (i != 0);
}

WASM_EXPORT BOOL HashToHexString(const BYTE *hash16, BYTE *buffer) {
    ULONG i;
    if (!hash16 || !buffer) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    for (i = 0; i < 16U; i++) {
        *buffer++ = low_nibble_to_hex((ULONG)(hash16[i] >> 4));
        *buffer++ = low_nibble_to_hex((ULONG)hash16[i]);
    }
    *buffer = 0;
    return TRUE;
}

WASM_EXPORT ULONG HashName(const CHAR *name) {
    ULONG length = mp_strlen(name);
    ULONG hash = ~length;
    while (length--) {
        hash = mp_rotl32(hash, 3U) ^ (BYTE)(*name++);
    }
    return hash;
}

WASM_EXPORT ULONG HashNameCaseInsensitive(const CHAR *name) {
    ULONG length = mp_strlen(name);
    ULONG hash = ~length;
    while (length--) {
        hash = mp_rotl32(hash, 3U) ^ ((BYTE)(*name++) & 0xDFU);
    }
    return hash;
}

WASM_EXPORT void UlongTimeToFileTime(ULONG ulong_time, ULONG *out_low, ULONG *out_high) {
    ULONGLONG ft = ((ULONGLONG)ulong_time + FILETIME_TO_ULONG_OFFSET) * FILETIME_UNITS_PER_SECOND;
    if (out_low) {
        *out_low = (ULONG)(ft & 0xFFFFFFFFULL);
    }
    if (out_high) {
        *out_high = (ULONG)(ft >> 32);
    }
}

WASM_EXPORT ULONG FileTimeToUlongTime(ULONG ft_low, ULONG ft_high) {
    ULONGLONG ft = ((ULONGLONG)ft_high << 32) | (ULONGLONG)ft_low;
    return (ULONG)((ft / FILETIME_UNITS_PER_SECOND) - FILETIME_TO_ULONG_OFFSET);
}

/* ---- MD5 implementation (base/mspatch/api/md5.c) ---- */

#define MD5_S11 7U
#define MD5_S12 12U
#define MD5_S13 17U
#define MD5_S14 22U
#define MD5_S21 5U
#define MD5_S22 9U
#define MD5_S23 14U
#define MD5_S24 20U
#define MD5_S31 4U
#define MD5_S32 11U
#define MD5_S33 16U
#define MD5_S34 23U
#define MD5_S41 6U
#define MD5_S42 10U
#define MD5_S43 15U
#define MD5_S44 21U

#define MD5_F(x, y, z) (((x) & (y)) | (~(x) & (z)))
#define MD5_G(x, y, z) (((x) & (z)) | ((y) & ~(z)))
#define MD5_H(x, y, z) ((x) ^ (y) ^ (z))
#define MD5_I(x, y, z) ((y) ^ ((x) | ~(z)))

#define MD5_FF(a, b, c, d, x, s, ac) \
    do { (a) += MD5_F((b), (c), (d)) + (x) + (ac); (a) = mp_rotl32((a), (s)); (a) += (b); } while (0)
#define MD5_GG(a, b, c, d, x, s, ac) \
    do { (a) += MD5_G((b), (c), (d)) + (x) + (ac); (a) = mp_rotl32((a), (s)); (a) += (b); } while (0)
#define MD5_HH(a, b, c, d, x, s, ac) \
    do { (a) += MD5_H((b), (c), (d)) + (x) + (ac); (a) = mp_rotl32((a), (s)); (a) += (b); } while (0)
#define MD5_II(a, b, c, d, x, s, ac) \
    do { (a) += MD5_I((b), (c), (d)) + (x) + (ac); (a) = mp_rotl32((a), (s)); (a) += (b); } while (0)

static void md5_init(MD5_HASH *h) {
    h->u.Word32[0] = 0x67452301U;
    h->u.Word32[1] = 0xEFCDAB89U;
    h->u.Word32[2] = 0x98BADCFEU;
    h->u.Word32[3] = 0x10325476U;
}

static void md5_update_64(MD5_HASH *h, const BYTE *chunk) {
    ULONG m[16];
    ULONG i;
    ULONG a = h->u.Word32[0];
    ULONG b = h->u.Word32[1];
    ULONG c = h->u.Word32[2];
    ULONG d = h->u.Word32[3];

    for (i = 0; i < 16U; i++) {
        m[i] = read_le32(chunk + (i * 4U));
    }

    /* Round 1 */
    MD5_FF(a, b, c, d, m[ 0], MD5_S11, 0xD76AA478U);
    MD5_FF(d, a, b, c, m[ 1], MD5_S12, 0xE8C7B756U);
    MD5_FF(c, d, a, b, m[ 2], MD5_S13, 0x242070DBU);
    MD5_FF(b, c, d, a, m[ 3], MD5_S14, 0xC1BDCEEEU);
    MD5_FF(a, b, c, d, m[ 4], MD5_S11, 0xF57C0FAFU);
    MD5_FF(d, a, b, c, m[ 5], MD5_S12, 0x4787C62AU);
    MD5_FF(c, d, a, b, m[ 6], MD5_S13, 0xA8304613U);
    MD5_FF(b, c, d, a, m[ 7], MD5_S14, 0xFD469501U);
    MD5_FF(a, b, c, d, m[ 8], MD5_S11, 0x698098D8U);
    MD5_FF(d, a, b, c, m[ 9], MD5_S12, 0x8B44F7AFU);
    MD5_FF(c, d, a, b, m[10], MD5_S13, 0xFFFF5BB1U);
    MD5_FF(b, c, d, a, m[11], MD5_S14, 0x895CD7BEU);
    MD5_FF(a, b, c, d, m[12], MD5_S11, 0x6B901122U);
    MD5_FF(d, a, b, c, m[13], MD5_S12, 0xFD987193U);
    MD5_FF(c, d, a, b, m[14], MD5_S13, 0xA679438EU);
    MD5_FF(b, c, d, a, m[15], MD5_S14, 0x49B40821U);

    /* Round 2 */
    MD5_GG(a, b, c, d, m[ 1], MD5_S21, 0xF61E2562U);
    MD5_GG(d, a, b, c, m[ 6], MD5_S22, 0xC040B340U);
    MD5_GG(c, d, a, b, m[11], MD5_S23, 0x265E5A51U);
    MD5_GG(b, c, d, a, m[ 0], MD5_S24, 0xE9B6C7AAU);
    MD5_GG(a, b, c, d, m[ 5], MD5_S21, 0xD62F105DU);
    MD5_GG(d, a, b, c, m[10], MD5_S22, 0x02441453U);
    MD5_GG(c, d, a, b, m[15], MD5_S23, 0xD8A1E681U);
    MD5_GG(b, c, d, a, m[ 4], MD5_S24, 0xE7D3FBC8U);
    MD5_GG(a, b, c, d, m[ 9], MD5_S21, 0x21E1CDE6U);
    MD5_GG(d, a, b, c, m[14], MD5_S22, 0xC33707D6U);
    MD5_GG(c, d, a, b, m[ 3], MD5_S23, 0xF4D50D87U);
    MD5_GG(b, c, d, a, m[ 8], MD5_S24, 0x455A14EDU);
    MD5_GG(a, b, c, d, m[13], MD5_S21, 0xA9E3E905U);
    MD5_GG(d, a, b, c, m[ 2], MD5_S22, 0xFCEFA3F8U);
    MD5_GG(c, d, a, b, m[ 7], MD5_S23, 0x676F02D9U);
    MD5_GG(b, c, d, a, m[12], MD5_S24, 0x8D2A4C8AU);

    /* Round 3 */
    MD5_HH(a, b, c, d, m[ 5], MD5_S31, 0xFFFA3942U);
    MD5_HH(d, a, b, c, m[ 8], MD5_S32, 0x8771F681U);
    MD5_HH(c, d, a, b, m[11], MD5_S33, 0x6D9D6122U);
    MD5_HH(b, c, d, a, m[14], MD5_S34, 0xFDE5380CU);
    MD5_HH(a, b, c, d, m[ 1], MD5_S31, 0xA4BEEA44U);
    MD5_HH(d, a, b, c, m[ 4], MD5_S32, 0x4BDECFA9U);
    MD5_HH(c, d, a, b, m[ 7], MD5_S33, 0xF6BB4B60U);
    MD5_HH(b, c, d, a, m[10], MD5_S34, 0xBEBFBC70U);
    MD5_HH(a, b, c, d, m[13], MD5_S31, 0x289B7EC6U);
    MD5_HH(d, a, b, c, m[ 0], MD5_S32, 0xEAA127FAU);
    MD5_HH(c, d, a, b, m[ 3], MD5_S33, 0xD4EF3085U);
    MD5_HH(b, c, d, a, m[ 6], MD5_S34, 0x04881D05U);
    MD5_HH(a, b, c, d, m[ 9], MD5_S31, 0xD9D4D039U);
    MD5_HH(d, a, b, c, m[12], MD5_S32, 0xE6DB99E5U);
    MD5_HH(c, d, a, b, m[15], MD5_S33, 0x1FA27CF8U);
    MD5_HH(b, c, d, a, m[ 2], MD5_S34, 0xC4AC5665U);

    /* Round 4 */
    MD5_II(a, b, c, d, m[ 0], MD5_S41, 0xF4292244U);
    MD5_II(d, a, b, c, m[ 7], MD5_S42, 0x432AFF97U);
    MD5_II(c, d, a, b, m[14], MD5_S43, 0xAB9423A7U);
    MD5_II(b, c, d, a, m[ 5], MD5_S44, 0xFC93A039U);
    MD5_II(a, b, c, d, m[12], MD5_S41, 0x655B59C3U);
    MD5_II(d, a, b, c, m[ 3], MD5_S42, 0x8F0CCC92U);
    MD5_II(c, d, a, b, m[10], MD5_S43, 0xFFEFF47DU);
    MD5_II(b, c, d, a, m[ 1], MD5_S44, 0x85845DD1U);
    MD5_II(a, b, c, d, m[ 8], MD5_S41, 0x6FA87E4FU);
    MD5_II(d, a, b, c, m[15], MD5_S42, 0xFE2CE6E0U);
    MD5_II(c, d, a, b, m[ 6], MD5_S43, 0xA3014314U);
    MD5_II(b, c, d, a, m[13], MD5_S44, 0x4E0811A1U);
    MD5_II(a, b, c, d, m[ 4], MD5_S41, 0xF7537E82U);
    MD5_II(d, a, b, c, m[11], MD5_S42, 0xBD3AF235U);
    MD5_II(c, d, a, b, m[ 2], MD5_S43, 0x2AD7D2BBU);
    MD5_II(b, c, d, a, m[ 9], MD5_S44, 0xEB86D391U);

    h->u.Word32[0] += a;
    h->u.Word32[1] += b;
    h->u.Word32[2] += c;
    h->u.Word32[3] += d;
}

static void md5_finalize(MD5_HASH *h, const BYTE *rem, ULONG rem_bytes, ULONGLONG total_bytes) {
    BYTE block[64];
    ULONGLONG total_bits = total_bytes * 8ULL;

    rem_bytes &= 63U;
    mp_memset(block, 0, 64U);
    if (rem_bytes > 0U) {
        mp_memcpy(block, rem, rem_bytes);
    }
    block[rem_bytes] = 0x80U;
    if (rem_bytes >= 56U) {
        md5_update_64(h, block);
        mp_memset(block, 0, 56U);
    }
    write_le32(block + 56U, (ULONG)(total_bits & 0xFFFFFFFFULL));
    write_le32(block + 60U, (ULONG)(total_bits >> 32));
    md5_update_64(h, block);
}

WASM_EXPORT BOOL ComputeCompleteMD5(const BYTE *data, ULONG data_len, BYTE *out_hash16) {
    MD5_HASH h;
    ULONG chunks;
    ULONG odd;
    const BYTE *p = data;

    if (!out_hash16 || (!data && data_len > 0U)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    md5_init(&h);
    chunks = data_len / 64U;
    odd = data_len & 63U;
    while (chunks--) {
        md5_update_64(&h, p);
        p += 64U;
    }
    md5_finalize(&h, p, odd, (ULONGLONG)data_len);
    mp_memcpy(out_hash16, h.u.Byte, 16U);
    return TRUE;
}

/* ---- Option flags and version validation (patchapi.h / patchapi.c) ---- */

WASM_EXPORT BOOL mspatcha_validate_patch_flags(DWORD option_flags) {
    if (option_flags & ~PATCH_OPTION_VALID_FLAGS) {
        g_last_error = ERROR_PATCH_INVALID_OPTIONS;
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOL mspatcha_validate_apply_flags(DWORD apply_option_flags) {
    if (apply_option_flags & ~APPLY_OPTION_VALID_FLAGS) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BYTE PatchVersion(ULONG patch_signature) {
    BYTE b0 = (BYTE)(patch_signature & 0xFFU);
    BYTE b1 = (BYTE)((patch_signature >> 8) & 0xFFU);
    BYTE b2 = (BYTE)((patch_signature >> 16) & 0xFFU);
    BYTE b3 = (BYTE)((patch_signature >> 24) & 0xFFU);

    if (b0 == 'P' && b1 == 'A' &&
        b2 >= '0' && b2 <= '9' &&
        b3 >= '0' && b3 <= '9') {
        return (BYTE)((b2 - '0') * 10 + (b3 - '0'));
    }
    return 0U;
}

/*
 * Validates a PA19 or PA30 patch signature and returns its numeric version
 * (19 for PA19, 30 for PA30, 0 for invalid/unknown).
 */
WASM_EXPORT BYTE mspatcha_validate_signature_bytes(const BYTE *buf, ULONG len) {
    ULONG sig;
    BYTE ver;
    if (!buf || len < 4U) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return 0U;
    }
    sig = read_le32(buf);
    ver = PatchVersion(sig);
    if (sig == PATCH_SIGNATURE_PA19 || sig == PATCH_SIGNATURE_PA30) {
        g_last_error = ERROR_SUCCESS;
        return ver;
    }
    if (ver > 19U) {
        g_last_error = ERROR_PATCH_NEWER_FORMAT;
    } else {
        g_last_error = ERROR_PATCH_CORRUPT;
    }
    return 0U;
}

/* ---- LZX window sizing (base/mspatch/api/patchlzx.c) ---- */

WASM_EXPORT ULONG LzxWindowSize(ULONG old_data_size, ULONG new_data_size, DWORD option_flags) {
    ULONG window_size;
    ULONG max_window = (option_flags & PATCH_OPTION_USE_LZX_LARGE) ? LZX_MAXWINDOW_32 : LZX_MAXWINDOW_8;
    ULONG rounded_old = ROUNDUP2(old_data_size, LZX_BLOCKSIZE);
    ULONG data_size;

    if (rounded_old > (0xFFFFFFFFU - new_data_size)) {
        data_size = max_window;
    } else {
        data_size = rounded_old + new_data_size;
        if (data_size > max_window) {
            data_size = max_window;
        }
    }

    window_size = LZX_MINWINDOW;
    while (window_size < data_size && window_size < max_window) {
        window_size <<= 1;
    }
    return window_size;
}

WASM_EXPORT ULONG LzxInsertSize(ULONG old_data_size, DWORD option_flags) {
    ULONG max_window = (option_flags & PATCH_OPTION_USE_LZX_LARGE) ? LZX_MAXWINDOW_32 : LZX_MAXWINDOW_8;
    if (old_data_size > max_window) {
        return max_window;
    }
    return old_data_size;
}

WASM_EXPORT ULONG EstimateLzxCompressionMemoryRequirement(
    ULONG old_data_size,
    ULONG new_data_size,
    ULONG option_flags
) {
    ULONG window_size = LzxWindowSize(old_data_size, new_data_size, option_flags);
    return (window_size * 9U) + 0x1A0000U;
}

WASM_EXPORT ULONG EstimateLzxDecompressionMemoryRequirement(
    ULONG old_data_size,
    ULONG new_data_size,
    ULONG option_flags
) {
    ULONG window_size = LzxWindowSize(old_data_size, new_data_size, option_flags);
    return window_size + 0x10000U;
}

/* ---- Variable-length integer coding (base/mspatch/api/patchapi.c) ---- */

WASM_EXPORT ULONG VariableLengthUnsignedEncode(BYTE *buffer, ULONG buf_cap, ULONG value) {
    ULONG pos = 0;
    BYTE byte;

    if (!buffer || buf_cap == 0U) {
        return 0U;
    }
    byte = (BYTE)(value & 0x7FU);
    value >>= 7;
    while (value != 0U) {
        if (pos >= buf_cap) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return 0U;
        }
        buffer[pos++] = byte;
        byte = (BYTE)(value & 0x7FU);
        value >>= 7;
    }
    if (pos >= buf_cap) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0U;
    }
    buffer[pos++] = (BYTE)(byte | 0x80U);
    return pos;
}

WASM_EXPORT ULONG VariableLengthUnsignedDecode(const BYTE *buffer, ULONG buf_len, ULONG *return_value) {
    ULONG pos = 0;
    ULONG value = 0;
    ULONG shift = 0;
    BYTE b;

    if (!buffer || !return_value || buf_len == 0U) {
        return 0U;
    }
    do {
        if (pos >= buf_len) {
            g_last_error = ERROR_PATCH_CORRUPT;
            return 0U;
        }
        b = buffer[pos++];
        value |= ((ULONG)(b & 0x7FU) << shift);
        shift += 7U;
    } while (!(b & 0x80U) && shift < 32U);

    *return_value = value;
    return pos;
}

WASM_EXPORT ULONG VariableLengthSignedEncode(BYTE *buffer, ULONG buf_cap, LONG value) {
    ULONG pos = 0;
    ULONG mag;
    BYTE byte;

    if (!buffer || buf_cap == 0U) {
        return 0U;
    }
    if (value < 0) {
        mag = (ULONG)(-(value + 1)) + 1U;
        byte = (BYTE)((mag & 0x3FU) | 0x40U);
    } else {
        mag = (ULONG)value;
        byte = (BYTE)(mag & 0x3FU);
    }
    mag >>= 6;
    while (mag != 0U) {
        if (pos >= buf_cap) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return 0U;
        }
        buffer[pos++] = byte;
        byte = (BYTE)(mag & 0x7FU);
        mag >>= 7;
    }
    if (pos >= buf_cap) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0U;
    }
    buffer[pos++] = (BYTE)(byte | 0x80U);
    return pos;
}

WASM_EXPORT ULONG VariableLengthSignedDecode(const BYTE *buffer, ULONG buf_len, LONG *return_value) {
    ULONG pos = 0;
    ULONG shift;
    ULONG mag;
    BYTE first;
    BYTE b;

    if (!buffer || !return_value || buf_len == 0U) {
        return 0U;
    }
    first = buffer[pos++];
    mag = (ULONG)(first & 0x3FU);
    shift = 6U;
    if (!(first & 0x80U)) {
        do {
            if (pos >= buf_len) {
                g_last_error = ERROR_PATCH_CORRUPT;
                return 0U;
            }
            b = buffer[pos++];
            mag |= ((ULONG)(b & 0x7FU) << shift);
            shift += 7U;
        } while (!(b & 0x80U) && shift < 32U);
    }
    if (first & 0x40U) {
        *return_value = -(LONG)mag;
    } else {
        *return_value = (LONG)mag;
    }
    return pos;
}

/* ---- Internal cursor helpers for header decode/encode ---- */

static BOOL rd_u8(const BYTE *buf, ULONG max_len, ULONG *pos, BYTE *out) {
    if (*pos >= max_len) {
        return FALSE;
    }
    *out = buf[(*pos)++];
    return TRUE;
}

static BOOL rd_u16(const BYTE *buf, ULONG max_len, ULONG *pos, USHORT *out) {
    if (max_len - *pos < 2U) {
        return FALSE;
    }
    *out = read_le16(buf + *pos);
    *pos += 2U;
    return TRUE;
}

static BOOL rd_u32(const BYTE *buf, ULONG max_len, ULONG *pos, ULONG *out) {
    if (max_len - *pos < 4U) {
        return FALSE;
    }
    *out = read_le32(buf + *pos);
    *pos += 4U;
    return TRUE;
}

static BOOL rd_vu(const BYTE *buf, ULONG max_len, ULONG *pos, ULONG *out) {
    ULONG n = VariableLengthUnsignedDecode(buf + *pos, max_len - *pos, out);
    if (n == 0U) {
        return FALSE;
    }
    *pos += n;
    return TRUE;
}

static BOOL rd_vs(const BYTE *buf, ULONG max_len, ULONG *pos, LONG *out) {
    ULONG n = VariableLengthSignedDecode(buf + *pos, max_len - *pos, out);
    if (n == 0U) {
        return FALSE;
    }
    *pos += n;
    return TRUE;
}

static BOOL wr_u8(BYTE *buf, ULONG max_len, ULONG *pos, BYTE v) {
    if (*pos >= max_len) {
        return FALSE;
    }
    buf[(*pos)++] = v;
    return TRUE;
}

static BOOL wr_u16(BYTE *buf, ULONG max_len, ULONG *pos, USHORT v) {
    if (max_len - *pos < 2U) {
        return FALSE;
    }
    write_le16(buf + *pos, v);
    *pos += 2U;
    return TRUE;
}

static BOOL wr_u32(BYTE *buf, ULONG max_len, ULONG *pos, ULONG v) {
    if (max_len - *pos < 4U) {
        return FALSE;
    }
    write_le32(buf + *pos, v);
    *pos += 4U;
    return TRUE;
}

static BOOL wr_vu(BYTE *buf, ULONG max_len, ULONG *pos, ULONG v) {
    ULONG n = VariableLengthUnsignedEncode(buf + *pos, max_len - *pos, v);
    if (n == 0U) {
        return FALSE;
    }
    *pos += n;
    return TRUE;
}

static BOOL wr_vs(BYTE *buf, ULONG max_len, ULONG *pos, LONG v) {
    ULONG n = VariableLengthSignedEncode(buf + *pos, max_len - *pos, v);
    if (n == 0U) {
        return FALSE;
    }
    *pos += n;
    return TRUE;
}

/* ---- PA19 patch header decoder (base/mspatch/api/patchapi.c) ---- */

WASM_EXPORT BOOL DecodePatchHeader(
    const BYTE *patch_header,
    ULONG patch_header_max_size,
    ULONG *out_header_actual_size
) {
    ULONG pos = 0;
    ULONG i, j;
    USHORT coff_base_hi;
    LONG delta;
    LONG delta_new;
    ULONG delta_pos;
    ULONG length;
    ULONG prev_offset;
    ULONG prev_old_rva;
    ULONG prev_new_rva;
    BYTE count_byte;

    if (!patch_header || patch_header_max_size < 16U) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return FALSE;
    }

    mp_memset(&g_header, 0, (ULONG)sizeof(g_header));
    g_ignore_used = 0;
    g_retain_used = 0;
    g_rift_used = 0;

    if (!rd_u32(patch_header, patch_header_max_size, &pos, &g_header.Signature)) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return FALSE;
    }

    if (g_header.Signature != PATCH_SIGNATURE_PA19) {
        if (PatchVersion(g_header.Signature) > PatchVersion(PATCH_SIGNATURE_PA19)) {
            g_last_error = ERROR_PATCH_NEWER_FORMAT;
        } else {
            g_last_error = ERROR_PATCH_CORRUPT;
        }
        return FALSE;
    }

    if (!rd_u32(patch_header, patch_header_max_size, &pos, &g_header.OptionFlags)) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return FALSE;
    }

    /* PATCH_OPTION_NO_TIMESTAMP is stored inverted for backward compatibility. */
    g_header.OptionFlags ^= PATCH_OPTION_NO_TIMESTAMP;

    if (g_header.OptionFlags & ~PATCH_OPTION_VALID_FLAGS) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return FALSE;
    }

    if (g_header.OptionFlags & PATCH_OPTION_EXTENDED_OPTIONS) {
        if (!rd_u32(patch_header, patch_header_max_size, &pos, &g_header.ExtendedOptionFlags)) {
            g_last_error = ERROR_PATCH_CORRUPT;
            return FALSE;
        }
    }

    if (!(g_header.OptionFlags & PATCH_OPTION_NO_TIMESTAMP)) {
        if (!rd_u32(patch_header, patch_header_max_size, &pos, &g_header.NewFileTime)) {
            g_last_error = ERROR_PATCH_CORRUPT;
            return FALSE;
        }
    }

    if (!(g_header.OptionFlags & PATCH_OPTION_NO_REBASE)) {
        if (!rd_u16(patch_header, patch_header_max_size, &pos, &coff_base_hi)) {
            g_last_error = ERROR_PATCH_CORRUPT;
            return FALSE;
        }
        g_header.NewFileCoffBase = ((ULONG)coff_base_hi) << 16;

        if (g_header.NewFileTime != 0U) {
            if (!rd_vs(patch_header, patch_header_max_size, &pos, &delta)) {
                g_last_error = ERROR_PATCH_CORRUPT;
                return FALSE;
            }
            g_header.NewFileCoffTime = g_header.NewFileTime - (ULONG)delta;
        } else {
            if (!rd_u32(patch_header, patch_header_max_size, &pos, &g_header.NewFileCoffTime)) {
                g_last_error = ERROR_PATCH_CORRUPT;
                return FALSE;
            }
        }
    }

    if (!(g_header.OptionFlags & PATCH_OPTION_NO_RESTIMEFIX)) {
        if (g_header.NewFileCoffTime != 0U) {
            if (!rd_vs(patch_header, patch_header_max_size, &pos, &delta)) {
                g_last_error = ERROR_PATCH_CORRUPT;
                return FALSE;
            }
            g_header.NewFileResTime = g_header.NewFileCoffTime - (ULONG)delta;
        } else {
            if (!rd_u32(patch_header, patch_header_max_size, &pos, &g_header.NewFileResTime)) {
                g_last_error = ERROR_PATCH_CORRUPT;
                return FALSE;
            }
        }
    }

    if (!rd_vu(patch_header, patch_header_max_size, &pos, &g_header.NewFileSize)) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return FALSE;
    }

    if (!rd_u32(patch_header, patch_header_max_size, &pos, &g_header.NewFileCrc)) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return FALSE;
    }

    if (!rd_u8(patch_header, patch_header_max_size, &pos, &count_byte)) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return FALSE;
    }

    if ((ULONG)count_byte > MAX_OLD_FILES) {
        g_last_error = ERROR_OUTOFMEMORY;
        return FALSE;
    }
    g_header.OldFileCount = (ULONG)count_byte;

    for (i = 0; i < g_header.OldFileCount; i++) {
        HEADER_OLD_FILE_INFO *ofi = &g_header.OldFiles[i];
        LONG old_size_signed;

        if (!rd_vs(patch_header, patch_header_max_size, &pos, &delta)) {
            g_last_error = ERROR_PATCH_CORRUPT;
            return FALSE;
        }
        old_size_signed = (LONG)g_header.NewFileSize + delta;
        if (old_size_signed < 0) {
            g_last_error = ERROR_PATCH_CORRUPT;
            return FALSE;
        }
        ofi->OldFileSize = (ULONG)old_size_signed;

        if (!rd_u32(patch_header, patch_header_max_size, &pos, &ofi->OldFileCrc)) {
            g_last_error = ERROR_PATCH_CORRUPT;
            return FALSE;
        }

        if (!rd_u8(patch_header, patch_header_max_size, &pos, &count_byte)) {
            g_last_error = ERROR_PATCH_CORRUPT;
            return FALSE;
        }
        ofi->IgnoreRangeCount = (ULONG)count_byte;
        ofi->IgnoreRangeStart = g_ignore_used;

        if (ofi->IgnoreRangeCount != 0U) {
            if (g_ignore_used + ofi->IgnoreRangeCount > MAX_IGNORE_RANGES) {
                g_last_error = ERROR_OUTOFMEMORY;
                return FALSE;
            }
            prev_offset = 0;
            for (j = 0; j < ofi->IgnoreRangeCount; j++) {
                PATCH_IGNORE_RANGE *ir = &g_ignore_pool[g_ignore_used++];
                if (!rd_vs(patch_header, patch_header_max_size, &pos, &delta) ||
                    !rd_vu(patch_header, patch_header_max_size, &pos, &length)) {
                    g_last_error = ERROR_PATCH_CORRUPT;
                    return FALSE;
                }
                ir->OffsetInOldFile = prev_offset + (ULONG)delta;
                ir->LengthInBytes = length;
                prev_offset = ir->OffsetInOldFile + length;
                if (prev_offset > ofi->OldFileSize) {
                    g_last_error = ERROR_PATCH_CORRUPT;
                    return FALSE;
                }
            }
        }

        if (!rd_u8(patch_header, patch_header_max_size, &pos, &count_byte)) {
            g_last_error = ERROR_PATCH_CORRUPT;
            return FALSE;
        }
        ofi->RetainRangeCount = (ULONG)count_byte;
        ofi->RetainRangeStart = g_retain_used;

        if (ofi->RetainRangeCount != 0U) {
            if (g_retain_used + ofi->RetainRangeCount > MAX_RETAIN_RANGES) {
                g_last_error = ERROR_OUTOFMEMORY;
                return FALSE;
            }
            prev_offset = 0;
            for (j = 0; j < ofi->RetainRangeCount; j++) {
                PATCH_RETAIN_RANGE *rr = &g_retain_pool[g_retain_used++];
                if (!rd_vs(patch_header, patch_header_max_size, &pos, &delta) ||
                    !rd_vs(patch_header, patch_header_max_size, &pos, &delta_new) ||
                    !rd_vu(patch_header, patch_header_max_size, &pos, &length)) {
                    g_last_error = ERROR_PATCH_CORRUPT;
                    return FALSE;
                }
                rr->OffsetInOldFile = prev_offset + (ULONG)delta;
                rr->OffsetInNewFile = rr->OffsetInOldFile + (ULONG)delta_new;
                rr->LengthInBytes = length;
                prev_offset = rr->OffsetInOldFile + length;
                if (prev_offset > ofi->OldFileSize ||
                    (prev_offset + (ULONG)delta_new) > g_header.NewFileSize) {
                    g_last_error = ERROR_PATCH_CORRUPT;
                    return FALSE;
                }
            }
        }

        if (!rd_vu(patch_header, patch_header_max_size, &pos, &ofi->RiftEntryCount)) {
            g_last_error = ERROR_PATCH_CORRUPT;
            return FALSE;
        }
        ofi->RiftEntryStart = g_rift_used;

        if (ofi->RiftEntryCount != 0U) {
            if (g_rift_used + ofi->RiftEntryCount > MAX_RIFT_ENTRIES) {
                g_last_error = ERROR_OUTOFMEMORY;
                return FALSE;
            }
            prev_old_rva = 0;
            prev_new_rva = 0;
            for (j = 0; j < ofi->RiftEntryCount; j++) {
                RIFT_ENTRY *re = &g_rift_pool[g_rift_used++];
                if (!rd_vu(patch_header, patch_header_max_size, &pos, &delta_pos) ||
                    !rd_vs(patch_header, patch_header_max_size, &pos, &delta_new)) {
                    g_last_error = ERROR_PATCH_CORRUPT;
                    return FALSE;
                }
                re->OldFileRva = prev_old_rva + delta_pos;
                re->NewFileRva = prev_new_rva + (ULONG)delta_new;
                prev_old_rva = re->OldFileRva;
                prev_new_rva = re->NewFileRva;
            }
        }

        if (!rd_vu(patch_header, patch_header_max_size, &pos, &ofi->PatchDataSize)) {
            g_last_error = ERROR_PATCH_CORRUPT;
            return FALSE;
        }
    }

    g_header.HeaderActualSize = pos;
    if (out_header_actual_size) {
        *out_header_actual_size = pos;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- PA19 header encoder (for building/round-tripping headers) ---- */

WASM_EXPORT ULONG mspatcha_encode_simple_pa19_header(
    BYTE *out_buf,
    ULONG out_cap,
    DWORD option_flags,
    ULONG new_file_time,
    ULONG new_file_size,
    ULONG new_file_crc,
    ULONG old_file_size,
    ULONG old_file_crc,
    ULONG patch_data_size,
    BOOL append_crc32
) {
    ULONG pos = 0;
    ULONG effective_flags = option_flags;
    LONG size_delta;
    ULONG crc;

    if (!out_buf || (effective_flags & ~PATCH_OPTION_VALID_FLAGS)) {
        g_last_error = ERROR_PATCH_INVALID_OPTIONS;
        return 0U;
    }
    if (new_file_time == 0U) {
        effective_flags |= PATCH_OPTION_NO_TIMESTAMP;
    }

    if (!wr_u32(out_buf, out_cap, &pos, PATCH_SIGNATURE_PA19) ||
        !wr_u32(out_buf, out_cap, &pos, effective_flags ^ PATCH_OPTION_NO_TIMESTAMP)) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0U;
    }

    if (effective_flags & PATCH_OPTION_EXTENDED_OPTIONS) {
        if (!wr_u32(out_buf, out_cap, &pos, 0U)) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return 0U;
        }
    }

    if (!(effective_flags & PATCH_OPTION_NO_TIMESTAMP)) {
        if (!wr_u32(out_buf, out_cap, &pos, new_file_time)) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return 0U;
        }
    }

    if (!(effective_flags & PATCH_OPTION_NO_REBASE)) {
        if (!wr_u16(out_buf, out_cap, &pos, 0x1000U)) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return 0U;
        }
        if (new_file_time != 0U) {
            if (!wr_vs(out_buf, out_cap, &pos, 0)) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return 0U;
            }
        } else {
            if (!wr_u32(out_buf, out_cap, &pos, 0x10000000U)) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return 0U;
            }
        }
    }

    if (!(effective_flags & PATCH_OPTION_NO_RESTIMEFIX)) {
        if (!(effective_flags & PATCH_OPTION_NO_REBASE)) {
            if (!wr_vs(out_buf, out_cap, &pos, 0)) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return 0U;
            }
        } else {
            if (!wr_u32(out_buf, out_cap, &pos, 0x10000000U)) {
                g_last_error = ERROR_INSUFFICIENT_BUFFER;
                return 0U;
            }
        }
    }

    if (!wr_vu(out_buf, out_cap, &pos, new_file_size) ||
        !wr_u32(out_buf, out_cap, &pos, new_file_crc) ||
        !wr_u8(out_buf, out_cap, &pos, 1U)) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0U;
    }

    size_delta = (LONG)(old_file_size - new_file_size);
    if (!wr_vs(out_buf, out_cap, &pos, size_delta) ||
        !wr_u32(out_buf, out_cap, &pos, old_file_crc) ||
        !wr_u8(out_buf, out_cap, &pos, 0U) || /* ignore range count */
        !wr_u8(out_buf, out_cap, &pos, 0U) || /* retain range count */
        !wr_vu(out_buf, out_cap, &pos, 0U) || /* rift count */
        !wr_vu(out_buf, out_cap, &pos, patch_data_size)) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return 0U;
    }

    if (append_crc32) {
        crc = Crc32(0xFFFFFFFFU, out_buf, pos);
        if (!wr_u32(out_buf, out_cap, &pos, crc)) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return 0U;
        }
    }

    g_last_error = ERROR_SUCCESS;
    return pos;
}

/* ---- Decoded header accessors ---- */

WASM_EXPORT ULONG mspatcha_header_signature(void) { return g_header.Signature; }
WASM_EXPORT ULONG mspatcha_header_option_flags(void) { return g_header.OptionFlags; }
WASM_EXPORT ULONG mspatcha_header_new_size(void) { return g_header.NewFileSize; }
WASM_EXPORT ULONG mspatcha_header_new_crc(void) { return g_header.NewFileCrc; }
WASM_EXPORT ULONG mspatcha_header_old_count(void) { return g_header.OldFileCount; }
WASM_EXPORT ULONG mspatcha_header_actual_size(void) { return g_header.HeaderActualSize; }
WASM_EXPORT ULONG mspatcha_header_old_size(ULONG idx) {
    return (idx < g_header.OldFileCount) ? g_header.OldFiles[idx].OldFileSize : 0U;
}
WASM_EXPORT ULONG mspatcha_header_old_crc(ULONG idx) {
    return (idx < g_header.OldFileCount) ? g_header.OldFiles[idx].OldFileCrc : 0U;
}
WASM_EXPORT ULONG mspatcha_header_old_patch_size(ULONG idx) {
    return (idx < g_header.OldFileCount) ? g_header.OldFiles[idx].PatchDataSize : 0U;
}
WASM_EXPORT ULONG mspatcha_header_old_ignore_count(ULONG idx) {
    return (idx < g_header.OldFileCount) ? g_header.OldFiles[idx].IgnoreRangeCount : 0U;
}
WASM_EXPORT ULONG mspatcha_header_old_retain_count(ULONG idx) {
    return (idx < g_header.OldFileCount) ? g_header.OldFiles[idx].RetainRangeCount : 0U;
}
WASM_EXPORT ULONG mspatcha_header_old_rift_count(ULONG idx) {
    return (idx < g_header.OldFileCount) ? g_header.OldFiles[idx].RiftEntryCount : 0U;
}

/* ---- Verify trailing CRC32 of a patch file (patchapi.c) ---- */

WASM_EXPORT BOOL mspatcha_verify_patch_crc32(const BYTE *patch_buf, ULONG patch_size) {
    ULONG crc = 0;
    if (!patch_buf || patch_size < 4U) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return FALSE;
    }
    if (!SafeCompleteCrc32(patch_buf, patch_size, &crc)) {
        return FALSE;
    }
    if (crc != 0xFFFFFFFFU) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return FALSE;
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- GetFilePatchSignatureA/W buffer digest calculation ---- */

static ULONG apply_zero_ranges_crc32(
    const BYTE *buf,
    ULONG buf_len,
    ULONG ignore_count,
    const ULONG *ignore_pairs,
    ULONG retain_count,
    const ULONG *retain_triples
) {
    ULONG crc = 0xFFFFFFFFU;
    ULONG i, r;
    for (i = 0; i < buf_len; i++) {
        BYTE b = buf[i];
        if (ignore_pairs) {
            for (r = 0; r < ignore_count; r++) {
                ULONG off = ignore_pairs[r * 2U];
                ULONG len = ignore_pairs[r * 2U + 1U];
                if (off + len <= buf_len && i >= off && i < off + len) {
                    b = 0U;
                    break;
                }
            }
        }
        if (b != 0U && retain_triples) {
            for (r = 0; r < retain_count; r++) {
                ULONG off = retain_triples[r * 3U];
                ULONG len = retain_triples[r * 3U + 1U];
                if (off + len <= buf_len && i >= off && i < off + len) {
                    b = 0U;
                    break;
                }
            }
        }
        crc = (crc >> 8) ^ gCrcTable32[(BYTE)((ULONG)b ^ crc)];
    }
    return crc ^ 0xFFFFFFFFU;
}

WASM_EXPORT BOOL GetFilePatchSignatureBufferA(
    const BYTE *file_buf,
    ULONG file_size,
    DWORD option_flags,
    ULONG ignore_count,
    const ULONG *ignore_pairs,
    ULONG retain_count,
    const ULONG *retain_triples,
    ULONG sig_buf_size,
    BYTE *sig_buf
) {
    ULONG i, r;
    BYTE hash16[16];

    if (!sig_buf || (!file_buf && file_size > 0U)) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }

    if (option_flags & PATCH_OPTION_SIGNATURE_MD5) {
        MD5_HASH h;
        BYTE block[64];
        ULONG pos = 0;

        if (sig_buf_size < 33U) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        md5_init(&h);
        while (file_size - pos >= 64U) {
            mp_memcpy(block, file_buf + pos, 64U);
            if (ignore_pairs) {
                for (r = 0; r < ignore_count; r++) {
                    ULONG off = ignore_pairs[r * 2U];
                    ULONG len = ignore_pairs[r * 2U + 1U];
                    if (off + len <= file_size) {
                        for (i = 0; i < 64U; i++) {
                            if (pos + i >= off && pos + i < off + len) {
                                block[i] = 0U;
                            }
                        }
                    }
                }
            }
            if (retain_triples) {
                for (r = 0; r < retain_count; r++) {
                    ULONG off = retain_triples[r * 3U];
                    ULONG len = retain_triples[r * 3U + 1U];
                    if (off + len <= file_size) {
                        for (i = 0; i < 64U; i++) {
                            if (pos + i >= off && pos + i < off + len) {
                                block[i] = 0U;
                            }
                        }
                    }
                }
            }
            md5_update_64(&h, block);
            pos += 64U;
        }
        {
            ULONG rem = file_size - pos;
            if (rem > 0U) {
                mp_memcpy(block, file_buf + pos, rem);
                if (ignore_pairs) {
                    for (r = 0; r < ignore_count; r++) {
                        ULONG off = ignore_pairs[r * 2U];
                        ULONG len = ignore_pairs[r * 2U + 1U];
                        if (off + len <= file_size) {
                            for (i = 0; i < rem; i++) {
                                if (pos + i >= off && pos + i < off + len) {
                                    block[i] = 0U;
                                }
                            }
                        }
                    }
                }
                if (retain_triples) {
                    for (r = 0; r < retain_count; r++) {
                        ULONG off = retain_triples[r * 3U];
                        ULONG len = retain_triples[r * 3U + 1U];
                        if (off + len <= file_size) {
                            for (i = 0; i < rem; i++) {
                                if (pos + i >= off && pos + i < off + len) {
                                    block[i] = 0U;
                                }
                            }
                        }
                    }
                }
            }
            md5_finalize(&h, block, rem, (ULONGLONG)file_size);
        }
        mp_memcpy(hash16, h.u.Byte, 16U);
        HashToHexString(hash16, sig_buf);
    } else {
        ULONG crc;
        if (sig_buf_size < 9U) {
            g_last_error = ERROR_INSUFFICIENT_BUFFER;
            return FALSE;
        }
        crc = apply_zero_ranges_crc32(
            file_buf, file_size,
            ignore_count, ignore_pairs,
            retain_count, retain_triples
        );
        DwordToHexString(crc, sig_buf);
    }

    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

WASM_EXPORT BOOL GetFilePatchSignatureBufferW(
    const BYTE *file_buf,
    ULONG file_size,
    DWORD option_flags,
    ULONG ignore_count,
    const ULONG *ignore_pairs,
    ULONG retain_count,
    const ULONG *retain_triples,
    ULONG sig_buf_size_bytes,
    WCHAR *sig_buf_w
) {
    BYTE ansi[40];
    ULONG len;
    ULONG i;

    if (!sig_buf_w) {
        g_last_error = ERROR_INVALID_PARAMETER;
        return FALSE;
    }
    if (!GetFilePatchSignatureBufferA(
            file_buf, file_size, option_flags,
            ignore_count, ignore_pairs, retain_count, retain_triples,
            (ULONG)sizeof(ansi), ansi)) {
        return FALSE;
    }
    len = mp_strlen((const CHAR *)ansi);
    if ((sig_buf_size_bytes / 2U) < (len + 1U)) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return FALSE;
    }
    for (i = 0; i <= len; i++) {
        sig_buf_w[i] = (WCHAR)ansi[i];
    }
    g_last_error = ERROR_SUCCESS;
    return TRUE;
}

/* ---- Raw copy/insert/RLE/XOR delta patch engine ---- */

/*
 * Raw delta format:
 *   Header (16 bytes):
 *     [0..3]   magic   = "MPDR" (0x5244504D)
 *     [4..7]   old_len = LE u32
 *     [8..11]  new_len = LE u32
 *     [12..15] new_crc = LE u32 (CRC32 of expected output)
 *   Stream of opcodes:
 *     RAW_OP_END       (0x00): end of stream
 *     RAW_OP_INSERT    (0x01) + vu(len) + len literal bytes
 *     RAW_OP_COPY      (0x02) + vu(old_off) + vu(len)
 *     RAW_OP_RLE       (0x03) + vu(len) + byte(fill)
 *     RAW_OP_XOR_DELTA (0x04) + vu(old_off) + vu(len) + len xor bytes
 */

WASM_EXPORT ULONG RawDeltaApply(
    const BYTE *old_buf,
    ULONG old_len,
    const BYTE *delta_buf,
    ULONG delta_len,
    BYTE *new_buf,
    ULONG new_cap,
    ULONG *out_new_len
) {
    ULONG magic, expected_old_len, expected_new_len, expected_crc;
    ULONG dpos = 16U;
    ULONG opos = 0U;
    BYTE op;
    ULONG actual_crc;

    if (!delta_buf || delta_len < 16U || (!old_buf && old_len > 0U) || (!new_buf && new_cap > 0U)) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return ERROR_PATCH_CORRUPT;
    }

    magic            = read_le32(delta_buf + 0U);
    expected_old_len = read_le32(delta_buf + 4U);
    expected_new_len = read_le32(delta_buf + 8U);
    expected_crc     = read_le32(delta_buf + 12U);

    if (magic != RAW_DELTA_MAGIC) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return ERROR_PATCH_CORRUPT;
    }
    if (old_len != expected_old_len) {
        g_last_error = ERROR_PATCH_WRONG_FILE;
        return ERROR_PATCH_WRONG_FILE;
    }
    if (new_cap < expected_new_len) {
        g_last_error = ERROR_INSUFFICIENT_BUFFER;
        return ERROR_INSUFFICIENT_BUFFER;
    }

    while (dpos < delta_len) {
        op = delta_buf[dpos++];
        if (op == RAW_OP_END) {
            break;
        } else if (op == RAW_OP_INSERT) {
            ULONG len = 0;
            if (!rd_vu(delta_buf, delta_len, &dpos, &len) ||
                len > delta_len - dpos ||
                len > expected_new_len - opos) {
                g_last_error = ERROR_PATCH_CORRUPT;
                return ERROR_PATCH_CORRUPT;
            }
            mp_memcpy(new_buf + opos, delta_buf + dpos, len);
            dpos += len;
            opos += len;
        } else if (op == RAW_OP_COPY) {
            ULONG off = 0, len = 0;
            if (!rd_vu(delta_buf, delta_len, &dpos, &off) ||
                !rd_vu(delta_buf, delta_len, &dpos, &len) ||
                off > old_len ||
                len > old_len - off ||
                len > expected_new_len - opos) {
                g_last_error = ERROR_PATCH_CORRUPT;
                return ERROR_PATCH_CORRUPT;
            }
            mp_memcpy(new_buf + opos, old_buf + off, len);
            opos += len;
        } else if (op == RAW_OP_RLE) {
            ULONG len = 0;
            BYTE fill = 0;
            if (!rd_vu(delta_buf, delta_len, &dpos, &len) ||
                !rd_u8(delta_buf, delta_len, &dpos, &fill) ||
                len > expected_new_len - opos) {
                g_last_error = ERROR_PATCH_CORRUPT;
                return ERROR_PATCH_CORRUPT;
            }
            mp_memset(new_buf + opos, fill, len);
            opos += len;
        } else if (op == RAW_OP_XOR_DELTA) {
            ULONG off = 0, len = 0, i;
            if (!rd_vu(delta_buf, delta_len, &dpos, &off) ||
                !rd_vu(delta_buf, delta_len, &dpos, &len) ||
                off > old_len ||
                len > old_len - off ||
                len > delta_len - dpos ||
                len > expected_new_len - opos) {
                g_last_error = ERROR_PATCH_CORRUPT;
                return ERROR_PATCH_CORRUPT;
            }
            for (i = 0; i < len; i++) {
                new_buf[opos + i] = (BYTE)(old_buf[off + i] ^ delta_buf[dpos + i]);
            }
            dpos += len;
            opos += len;
        } else {
            g_last_error = ERROR_PATCH_DECODE_FAILURE;
            return ERROR_PATCH_DECODE_FAILURE;
        }
    }

    if (opos != expected_new_len) {
        g_last_error = ERROR_PATCH_CORRUPT;
        return ERROR_PATCH_CORRUPT;
    }

    actual_crc = Crc32(0xFFFFFFFFU, new_buf, expected_new_len) ^ 0xFFFFFFFFU;
    if (actual_crc != expected_crc) {
        g_last_error = ERROR_PATCH_WRONG_FILE;
        return ERROR_PATCH_WRONG_FILE;
    }

    if (out_new_len) {
        *out_new_len = opos;
    }
    g_last_error = ERROR_SUCCESS;
    return ERROR_SUCCESS;
}

/* ---- Full PA19 TestApply / Apply over in-memory buffers ---- */

WASM_EXPORT BOOL TestApplyPatchToBuffer(
    const BYTE *patch_buf,
    ULONG patch_size,
    const BYTE *old_buf,
    ULONG old_size,
    DWORD apply_option_flags
) {
    ULONG header_size = 0;
    ULONG old_crc = 0;
    ULONG i;

    if (!mspatcha_validate_apply_flags(apply_option_flags)) {
        return FALSE;
    }
    if (!mspatcha_verify_patch_crc32(patch_buf, patch_size)) {
        return FALSE;
    }
    if (!DecodePatchHeader(patch_buf, patch_size - 4U, &header_size)) {
        return FALSE;
    }

    /* Check if old file is already identical to new file. */
    if (old_size == g_header.NewFileSize) {
        old_crc = Crc32(0xFFFFFFFFU, old_buf, old_size) ^ 0xFFFFFFFFU;
        if (old_crc == g_header.NewFileCrc) {
            if (apply_option_flags & APPLY_OPTION_FAIL_IF_EXACT) {
                g_last_error = ERROR_PATCH_NOT_NECESSARY;
                return FALSE;
            }
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }

    /* Match against each old file entry in header. */
    for (i = 0; i < g_header.OldFileCount; i++) {
        const HEADER_OLD_FILE_INFO *ofi = &g_header.OldFiles[i];
        if (ofi->OldFileSize != old_size) {
            continue;
        }
        old_crc = Crc32(0xFFFFFFFFU, old_buf, old_size) ^ 0xFFFFFFFFU;
        if (old_crc == ofi->OldFileCrc) {
            if (ofi->PatchDataSize == 0U && (apply_option_flags & APPLY_OPTION_FAIL_IF_CLOSE)) {
                g_last_error = ERROR_PATCH_NOT_NECESSARY;
                return FALSE;
            }
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }

    g_last_error = ERROR_PATCH_WRONG_FILE;
    return FALSE;
}

WASM_EXPORT BOOL ApplyPatchToBuffer(
    const BYTE *patch_buf,
    ULONG patch_size,
    const BYTE *old_buf,
    ULONG old_size,
    BYTE *new_buf,
    ULONG new_cap,
    ULONG *out_new_size,
    DWORD apply_option_flags
) {
    ULONG header_size = 0;
    ULONG patch_offset;
    ULONG i;
    ULONG old_crc;

    if (!mspatcha_validate_apply_flags(apply_option_flags)) {
        return FALSE;
    }
    if (!mspatcha_verify_patch_crc32(patch_buf, patch_size)) {
        return FALSE;
    }
    if (!DecodePatchHeader(patch_buf, patch_size - 4U, &header_size)) {
        return FALSE;
    }

    if (old_size == g_header.NewFileSize) {
        old_crc = Crc32(0xFFFFFFFFU, old_buf, old_size) ^ 0xFFFFFFFFU;
        if (old_crc == g_header.NewFileCrc) {
            if (apply_option_flags & APPLY_OPTION_FAIL_IF_EXACT) {
                g_last_error = ERROR_PATCH_NOT_NECESSARY;
                return FALSE;
            }
            if (!(apply_option_flags & APPLY_OPTION_TEST_ONLY)) {
                if (!new_buf || new_cap < old_size) {
                    g_last_error = ERROR_INSUFFICIENT_BUFFER;
                    return FALSE;
                }
                mp_memcpy(new_buf, old_buf, old_size);
                if (out_new_size) {
                    *out_new_size = old_size;
                }
            }
            g_last_error = ERROR_SUCCESS;
            return TRUE;
        }
    }

    patch_offset = header_size;
    for (i = 0; i < g_header.OldFileCount; i++) {
        const HEADER_OLD_FILE_INFO *ofi = &g_header.OldFiles[i];
        if (ofi->OldFileSize == old_size) {
            old_crc = Crc32(0xFFFFFFFFU, old_buf, old_size) ^ 0xFFFFFFFFU;
            if (old_crc == ofi->OldFileCrc) {
                if (ofi->PatchDataSize == 0U) {
                    if (apply_option_flags & APPLY_OPTION_FAIL_IF_CLOSE) {
                        g_last_error = ERROR_PATCH_NOT_NECESSARY;
                        return FALSE;
                    }
                    if (!(apply_option_flags & APPLY_OPTION_TEST_ONLY)) {
                        if (!new_buf || new_cap < old_size) {
                            g_last_error = ERROR_INSUFFICIENT_BUFFER;
                            return FALSE;
                        }
                        mp_memcpy(new_buf, old_buf, old_size);
                        if (out_new_size) {
                            *out_new_size = old_size;
                        }
                    }
                    g_last_error = ERROR_SUCCESS;
                    return TRUE;
                }

                if (apply_option_flags & APPLY_OPTION_TEST_ONLY) {
                    g_last_error = ERROR_SUCCESS;
                    return TRUE;
                }

                if (patch_offset > patch_size - 4U ||
                    ofi->PatchDataSize > (patch_size - 4U) - patch_offset) {
                    g_last_error = ERROR_PATCH_NOT_AVAILABLE;
                    return FALSE;
                }

                if (RawDeltaApply(
                        old_buf, old_size,
                        patch_buf + patch_offset, ofi->PatchDataSize,
                        new_buf, new_cap, out_new_size) == ERROR_SUCCESS) {
                    return TRUE;
                }
                return FALSE;
            }
        }
        patch_offset += ofi->PatchDataSize;
    }

    g_last_error = ERROR_PATCH_WRONG_FILE;
    return FALSE;
}
