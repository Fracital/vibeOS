/*
 * NT 5.1 (Windows XP) ntdll.dll core RTL routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/rtl/checksum.c:  RtlCrc32Table, RtlComputeCrc32
 *   - base/ntos/rtl/byteswap.c:  RtlUshortByteSwap, RtlUlongByteSwap,
 *                                RtlUlonglongByteSwap
 *   - base/ntos/rtl/random.c:    RtlUniform, RtlRandom, RtlRandomEx
 *   - base/ntos/rtl/rtldata.c:   RtlpRandomConstantVector,
 *                                RtlpRandomExAuxVarY,
 *                                RtlpRandomExConstantVector
 *   - base/ntos/rtl/bitmap.c:    RtlpBitsClearLow, RtlpBitsClearHigh,
 *                                RtlpBitsClearTotal, RtlInitializeBitMap,
 *                                RtlClearAllBits, RtlSetAllBits,
 *                                RtlSetBits, RtlClearBits, RtlAreBitsSet,
 *                                RtlAreBitsClear, RtlNumberOfSetBits,
 *                                RtlNumberOfClearBits, RtlFindClearBits,
 *                                RtlFindSetBits, RtlFindClearBitsAndSet,
 *                                RtlFindSetBitsAndClear,
 *                                RtlFindLongestRunClear,
 *                                RtlFindMostSignificantBit,
 *                                RtlFindLeastSignificantBit
 *   - base/ntos/rtl/string.c:    RtlInitString, RtlInitAnsiString,
 *                                RtlInitUnicodeString, RtlInitUnicodeStringEx,
 *                                RtlCopyString, RtlCopyUnicodeString,
 *                                RtlUpperChar, RtlCompareString,
 *                                RtlEqualString, RtlPrefixString,
 *                                RtlAppendStringToString,
 *                                RtlAppendAsciizToString,
 *                                RtlAppendUnicodeStringToString,
 *                                RtlAppendUnicodeToString,
 *                                RtlCompareUnicodeString,
 *                                RtlEqualUnicodeString,
 *                                RtlPrefixUnicodeString
 *   - base/ntos/rtl/cnvint.c:    RtlpIntegerChars, RtlpIntegerWChars,
 *                                RtlIntegerToChar, RtlCharToInteger,
 *                                RtlUnicodeStringToInteger,
 *                                RtlIntegerToUnicodeString,
 *                                RtlLargeIntegerToChar,
 *                                RtlInt64ToUnicodeString
 *   - base/ntos/rtl/time.c:      SecondsToStartOf1970, SecondsToStartOf1980,
 *                                RtlTimeToSecondsSince1970,
 *                                RtlSecondsSince1970ToTime,
 *                                RtlTimeToSecondsSince1980,
 *                                RtlSecondsSince1980ToTime
 *   - Memory primitives:         RtlFillMemory, RtlZeroMemory, RtlMoveMemory,
 *                                RtlCompareMemory, RtlCompareMemoryUlong
 *
 * Export names verified against base/ntdll/ntdlldef.src.
 * Zero imports, no stubs, no mocks, no placeholders, plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BOOLEAN;
typedef uint8_t  UCHAR;
typedef int8_t   CCHAR;
typedef char     CHAR;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef uint32_t ULONG;
typedef uint32_t ULONG32;
typedef int32_t  LONG;
typedef int32_t  NTSTATUS;
typedef uint64_t ULONGLONG;
typedef int64_t  LONGLONG;
typedef uintptr_t SIZE_T;

typedef CHAR *PCHAR;
typedef CHAR *PSZ;
typedef const CHAR *PCSZ;
typedef WCHAR *PWSTR;
typedef const WCHAR *PCWSTR;
typedef ULONG *PULONG;
typedef UCHAR *PUCHAR;
typedef void *PVOID;
typedef const void *PCVOID;

#define TRUE  1u
#define FALSE 0u
#ifndef NULL
#define NULL ((void *)0)
#endif

#define UNICODE_NULL ((WCHAR)0)
#define UNICODE_STRING_MAX_CHARS 32767u

#define STATUS_SUCCESS           ((NTSTATUS)0x00000000)
#define STATUS_BUFFER_OVERFLOW   ((NTSTATUS)0x80000005)
#define STATUS_BUFFER_TOO_SMALL  ((NTSTATUS)0xC0000023)
#define STATUS_INVALID_PARAMETER ((NTSTATUS)0xC000000D)
#define STATUS_NAME_TOO_LONG     ((NTSTATUS)0xC0000106)

typedef struct {
    USHORT Length;
    USHORT MaximumLength;
    CHAR  *Buffer;
} STRING, *PSTRING, ANSI_STRING, *PANSI_STRING;

typedef struct {
    USHORT Length;
    USHORT MaximumLength;
    WCHAR *Buffer;
} UNICODE_STRING, *PUNICODE_STRING;

typedef const UNICODE_STRING *PCUNICODE_STRING;

typedef struct {
    ULONG  SizeOfBitMap;
    PULONG Buffer;
} RTL_BITMAP, *PRTL_BITMAP;

typedef const RTL_BITMAP *PCRTL_BITMAP;

typedef union {
    struct {
        ULONG LowPart;
        LONG  HighPart;
    };
    LONGLONG QuadPart;
} LARGE_INTEGER, *PLARGE_INTEGER;

typedef union {
    struct {
        ULONG LowPart;
        ULONG HighPart;
    };
    ULONGLONG QuadPart;
} ULARGE_INTEGER, *PULARGE_INTEGER;

/* ---- Internal freestanding helpers ---- */

static SIZE_T rtl_strlen(const char *s)
{
    SIZE_T n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static SIZE_T rtl_wcslen(const WCHAR *s)
{
    SIZE_T n = 0;
    while (s[n] != 0) {
        n++;
    }
    return n;
}

static WCHAR rtl_upcase_ascii(WCHAR ch)
{
    if (ch >= (WCHAR)'a' && ch <= (WCHAR)'z') {
        return (WCHAR)(ch ^ 0x20u);
    }
    return ch;
}

/* ============================================================================
 * 1. Memory primitives (ntdlldef.src exports)
 * ============================================================================ */

WASM_EXPORT void RtlFillMemory(PVOID Destination, SIZE_T Length, UCHAR Fill)
{
    PUCHAR dst = (PUCHAR)Destination;
    for (SIZE_T i = 0; i < Length; i++) {
        dst[i] = Fill;
    }
}

WASM_EXPORT void RtlZeroMemory(PVOID Destination, SIZE_T Length)
{
    PUCHAR dst = (PUCHAR)Destination;
    for (SIZE_T i = 0; i < Length; i++) {
        dst[i] = 0u;
    }
}

WASM_EXPORT void RtlMoveMemory(PVOID Destination, PCVOID Source, SIZE_T Length)
{
    PUCHAR dst = (PUCHAR)Destination;
    const UCHAR *src = (const UCHAR *)Source;

    if (dst == src || Length == 0) {
        return;
    }
    if (dst < src) {
        for (SIZE_T i = 0; i < Length; i++) {
            dst[i] = src[i];
        }
    } else {
        for (SIZE_T i = Length; i > 0; i--) {
            dst[i - 1] = src[i - 1];
        }
    }
}

WASM_EXPORT SIZE_T RtlCompareMemory(PCVOID Source1, PCVOID Source2, SIZE_T Length)
{
    const UCHAR *s1 = (const UCHAR *)Source1;
    const UCHAR *s2 = (const UCHAR *)Source2;
    SIZE_T i = 0;
    while (i < Length && s1[i] == s2[i]) {
        i++;
    }
    return i;
}

WASM_EXPORT SIZE_T RtlCompareMemoryUlong(PVOID Source, SIZE_T Length, ULONG Pattern)
{
    const ULONG *p = (const ULONG *)Source;
    SIZE_T count = Length / sizeof(ULONG);
    SIZE_T i = 0;
    while (i < count && p[i] == Pattern) {
        i++;
    }
    return i * sizeof(ULONG);
}

/* ============================================================================
 * 2. CRC32 checksum (base/ntos/rtl/checksum.c)
 * ============================================================================ */

static const ULONG32 RtlCrc32Table[256] = {
    0x00000000, 0x77073096, 0xee0e612c, 0x990951ba, 0x076dc419, 0x706af48f,
    0xe963a535, 0x9e6495a3, 0x0edb8832, 0x79dcb8a4, 0xe0d5e91e, 0x97d2d988,
    0x09b64c2b, 0x7eb17cbd, 0xe7b82d07, 0x90bf1d91, 0x1db71064, 0x6ab020f2,
    0xf3b97148, 0x84be41de, 0x1adad47d, 0x6ddde4eb, 0xf4d4b551, 0x83d385c7,
    0x136c9856, 0x646ba8c0, 0xfd62f97a, 0x8a65c9ec, 0x14015c4f, 0x63066cd9,
    0xfa0f3d63, 0x8d080df5, 0x3b6e20c8, 0x4c69105e, 0xd56041e4, 0xa2677172,
    0x3c03e4d1, 0x4b04d447, 0xd20d85fd, 0xa50ab56b, 0x35b5a8fa, 0x42b2986c,
    0xdbbbc9d6, 0xacbcf940, 0x32d86ce3, 0x45df5c75, 0xdcd60dcf, 0xabd13d59,
    0x26d930ac, 0x51de003a, 0xc8d75180, 0xbfd06116, 0x21b4f4b5, 0x56b3c423,
    0xcfba9599, 0xb8bda50f, 0x2802b89e, 0x5f058808, 0xc60cd9b2, 0xb10be924,
    0x2f6f7c87, 0x58684c11, 0xc1611dab, 0xb6662d3d, 0x76dc4190, 0x01db7106,
    0x98d220bc, 0xefd5102a, 0x71b18589, 0x06b6b51f, 0x9fbfe4a5, 0xe8b8d433,
    0x7807c9a2, 0x0f00f934, 0x9609a88e, 0xe10e9818, 0x7f6a0dbb, 0x086d3d2d,
    0x91646c97, 0xe6635c01, 0x6b6b51f4, 0x1c6c6162, 0x856530d8, 0xf262004e,
    0x6c0695ed, 0x1b01a57b, 0x8208f4c1, 0xf50fc457, 0x65b0d9c6, 0x12b7e950,
    0x8bbeb8ea, 0xfcb9887c, 0x62dd1ddf, 0x15da2d49, 0x8cd37cf3, 0xfbd44c65,
    0x4db26158, 0x3ab551ce, 0xa3bc0074, 0xd4bb30e2, 0x4adfa541, 0x3dd895d7,
    0xa4d1c46d, 0xd3d6f4fb, 0x4369e96a, 0x346ed9fc, 0xad678846, 0xda60b8d0,
    0x44042d73, 0x33031de5, 0xaa0a4c5f, 0xdd0d7cc9, 0x5005713c, 0x270241aa,
    0xbe0b1010, 0xc90c2086, 0x5768b525, 0x206f85b3, 0xb966d409, 0xce61e49f,
    0x5edef90e, 0x29d9c998, 0xb0d09822, 0xc7d7a8b4, 0x59b33d17, 0x2eb40d81,
    0xb7bd5c3b, 0xc0ba6cad, 0xedb88320, 0x9abfb3b6, 0x03b6e20c, 0x74b1d29a,
    0xead54739, 0x9dd277af, 0x04db2615, 0x73dc1683, 0xe3630b12, 0x94643b84,
    0x0d6d6a3e, 0x7a6a5aa8, 0xe40ecf0b, 0x9309ff9d, 0x0a00ae27, 0x7d079eb1,
    0xf00f9344, 0x8708a3d2, 0x1e01f268, 0x6906c2fe, 0xf762575d, 0x806567cb,
    0x196c3671, 0x6e6b06e7, 0xfed41b76, 0x89d32be0, 0x10da7a5a, 0x67dd4acc,
    0xf9b9df6f, 0x8ebeeff9, 0x17b7be43, 0x60b08ed5, 0xd6d6a3e8, 0xa1d1937e,
    0x38d8c2c4, 0x4fdff252, 0xd1bb67f1, 0xa6bc5767, 0x3fb506dd, 0x48b2364b,
    0xd80d2bda, 0xaf0a1b4c, 0x36034af6, 0x41047a60, 0xdf60efc3, 0xa867df55,
    0x316e8eef, 0x4669be79, 0xcb61b38c, 0xbc66831a, 0x256fd2a0, 0x5268e236,
    0xcc0c7795, 0xbb0b4703, 0x220216b9, 0x5505262f, 0xc5ba3bbe, 0xb2bd0b28,
    0x2bb45a92, 0x5cb36a04, 0xc2d7ffa7, 0xb5d0cf31, 0x2cd99e8b, 0x5bdeae1d,
    0x9b64c2b0, 0xec63f226, 0x756aa39c, 0x026d930a, 0x9c0906a9, 0xeb0e363f,
    0x72076785, 0x05005713, 0x95bf4a82, 0xe2b87a14, 0x7bb12bae, 0x0cb61b38,
    0x92d28e9b, 0xe5d5be0d, 0x7cdcefb7, 0x0bdbdf21, 0x86d3d2d4, 0xf1d4e242,
    0x68ddb3f8, 0x1fda836e, 0x81be16cd, 0xf6b9265b, 0x6fb077e1, 0x18b74777,
    0x88085ae6, 0xff0f6a70, 0x66063bca, 0x11010b5c, 0x8f659eff, 0xf862ae69,
    0x616bffd3, 0x166ccf45, 0xa00ae278, 0xd70dd2ee, 0x4e048354, 0x3903b3c2,
    0xa7672661, 0xd06016f7, 0x4969474d, 0x3e6e77db, 0xaed16a4a, 0xd9d65adc,
    0x40df0b66, 0x37d83bf0, 0xa9bcae53, 0xdebb9ec5, 0x47b2cf7f, 0x30b5ffe9,
    0xbdbdf21c, 0xcabac28a, 0x53b39330, 0x24b4a3a6, 0xbad03605, 0xcdd70693,
    0x54de5729, 0x23d967bf, 0xb3667a2e, 0xc4614ab8, 0x5d681b02, 0x2a6f2b94,
    0xb40bbe37, 0xc30c8ea1, 0x5a05df1b, 0x2d02ef8d
};

WASM_EXPORT ULONG32 RtlComputeCrc32(ULONG32 PartialCrc, const UCHAR *Buffer, ULONG Length)
{
    ULONG32 Crc = PartialCrc ^ 0xffffffffu;
    for (ULONG i = 0; i < Length; i++) {
        Crc = RtlCrc32Table[(Crc ^ Buffer[i]) & 0xffu] ^ (Crc >> 8);
    }
    return Crc ^ 0xffffffffu;
}

/* ============================================================================
 * 3. Endian byte swapping (base/ntos/rtl/byteswap.c)
 * ============================================================================ */

WASM_EXPORT USHORT RtlUshortByteSwap(USHORT Source)
{
    return (USHORT)((Source << 8) | (Source >> 8));
}

WASM_EXPORT ULONG RtlUlongByteSwap(ULONG Source)
{
    return ((Source)              << 24) |
           ((Source & 0x0000FF00u) << 8) |
           ((Source & 0x00FF0000u) >> 8) |
           ((Source)              >> 24);
}

WASM_EXPORT ULONGLONG RtlUlonglongByteSwap(ULONGLONG Source)
{
    return ((Source)                          << 56) |
           ((Source & 0x000000000000FF00ULL)  << 40) |
           ((Source & 0x0000000000FF0000ULL)  << 24) |
           ((Source & 0x00000000FF000000ULL)  << 8)  |
           ((Source & 0x000000FF00000000ULL)  >> 8)  |
           ((Source & 0x0000FF0000000000ULL)  >> 24) |
           ((Source & 0x00FF000000000000ULL)  >> 40) |
           ((Source)                          >> 56);
}

/* ============================================================================
 * 4. Random number generators (base/ntos/rtl/random.c + rtldata.c)
 * ============================================================================ */

#define RTL_RAND_MULTIPLIER ((ULONG)(0x80000000u - 19u))
#define RTL_RAND_INCREMENT  ((ULONG)(0x80000000u - 61u))
#define RTL_RAND_MODULUS    ((ULONG)(0x80000000u - 1u))

#define UniformMacro(Seed) \
    (*(Seed) = (((RTL_RAND_MULTIPLIER * (*(Seed))) + RTL_RAND_INCREMENT) % RTL_RAND_MODULUS))

static ULONG RtlpRandomConstantVector[128] = {
    0x4c8bc0aa, 0x4c022957, 0x2232827a, 0x2f1e7626, 0x7f8bdafb, 0x5c37d02a, 0x0ab48f72, 0x2f0c4ffa,
    0x290e1954, 0x6b635f23, 0x5d3885c0, 0x74b49ff8, 0x5155fa54, 0x6214ad3f, 0x111e9c29, 0x242a3a09,
    0x75932ae1, 0x40ac432e, 0x54f7ba7a, 0x585ccbd5, 0x6df5c727, 0x0374dad1, 0x7112b3f1, 0x735fc311,
    0x404331a9, 0x74d97781, 0x64495118, 0x323e04be, 0x5974b425, 0x4862e393, 0x62389c1d, 0x28a68b82,
    0x0f95da37, 0x7a50bbc6, 0x09b0091c, 0x22cdb7b4, 0x4faaed26, 0x66417ccd, 0x189e4bfa, 0x1ce4e8dd,
    0x5274c742, 0x3bdcf4dc, 0x2d94e907, 0x32eac016, 0x26d33ca3, 0x60415a8a, 0x31f57880, 0x68c8aa52,
    0x23eb16da, 0x6204f4a1, 0x373927c1, 0x0d24eb7c, 0x06dd7379, 0x2b3be507, 0x0f9c55b1, 0x2c7925eb,
    0x36d67c9a, 0x42f831d9, 0x5e3961cb, 0x65d637a8, 0x24bb3820, 0x4d08e33d, 0x2188754f, 0x147e409e,
    0x6a9620a0, 0x62e26657, 0x7bd8ce81, 0x11da0abb, 0x5f9e7b50, 0x23e444b6, 0x25920c78, 0x5fc894f0,
    0x5e338cbb, 0x404237fd, 0x1d60f80f, 0x320a1743, 0x76013d2b, 0x070294ee, 0x695e243b, 0x56b177fd,
    0x752492e1, 0x6decd52f, 0x125f5219, 0x139d2e78, 0x1898d11e, 0x2f7ee785, 0x4db405d8, 0x1a028a35,
    0x63f6f323, 0x1f6d0078, 0x307cfd67, 0x3f32a78a, 0x6980796c, 0x462b3d83, 0x34b639f2, 0x53fce379,
    0x74ba50f4, 0x1abc2c4b, 0x5eeaeb8d, 0x335a7a0d, 0x3973dd20, 0x0462d66b, 0x159813ff, 0x1e4643fd,
    0x06bc5c62, 0x3115e3fc, 0x09101613, 0x47af2515, 0x4f11ec54, 0x78b99911, 0x3db8dd44, 0x1ec10b9b,
    0x5b5506ca, 0x773ce092, 0x567be81a, 0x5475b975, 0x7a2cde1a, 0x494536f5, 0x34737bb4, 0x76d9750b,
    0x2a1f6232, 0x2e49644d, 0x7dddcbe7, 0x500cebdb, 0x619dab9e, 0x48c626fe, 0x1cda3193, 0x52dabe9d
};

static ULONG RtlpRandomExAuxVarY = 0x7775fb16u;

static ULONG RtlpRandomExConstantVector[128] = {
    0x4c8bc0aa, 0x51a0b326, 0x7112b3f1, 0x1b9ca4e1, 0x735fc311, 0x6fe48580, 0x320a1743, 0x494045ca,
    0x103ad1c5, 0x4ba26e25, 0x62f1d304, 0x280d5677, 0x070294ee, 0x7acef21a, 0x62a407d5, 0x2dd36af5,
    0x194f0f95, 0x1f21d7b4, 0x307cfd67, 0x66b9311e, 0x60415a8a, 0x5b264785, 0x3c28b0e4, 0x08faded7,
    0x556175ce, 0x29c44179, 0x666f23c9, 0x65c057d8, 0x72b97abc, 0x7c3be3d0, 0x478e1753, 0x3074449b,
    0x675ee842, 0x53f4c2de, 0x44d58949, 0x6426cf59, 0x111e9c29, 0x3aba68b9, 0x242a3a09, 0x50ddb118,
    0x7f8bdafb, 0x089ebf23, 0x5c37d02a, 0x27db8ca6, 0x0ab48f72, 0x34995a4e, 0x189e4bfa, 0x2c405c36,
    0x373927c1, 0x66c20c71, 0x5f991360, 0x67a38fa3, 0x4edc56aa, 0x25a59126, 0x34b639f2, 0x1679b2ce,
    0x54f7ba7a, 0x319d28b5, 0x5155fa54, 0x769e6b87, 0x323e04be, 0x4565a5aa, 0x5974b425, 0x5c56a104,
    0x25920c78, 0x362912dc, 0x7af3996f, 0x5feb9c87, 0x618361bf, 0x433fbe97, 0x0244da8e, 0x54e3c739,
    0x33183689, 0x3533f398, 0x0d24eb7c, 0x06428590, 0x09101613, 0x53ce5c5a, 0x47af2515, 0x2e003f35,
    0x15fb4ed5, 0x5e5925f4, 0x7f622ea7, 0x0bb6895f, 0x2173cdb6, 0x0467bb41, 0x2c4d19f1, 0x364712e1,
    0x78b99911, 0x0a39a380, 0x3db8dd44, 0x6b4793b8, 0x09b0091c, 0x47ef52b0, 0x293cdcb3, 0x707b9e7b,
    0x26d33ca3, 0x1e527faa, 0x3fe08625, 0x42560b04, 0x139d2e78, 0x0b558cdb, 0x28a68b82, 0x7ba3a51d,
    0x52dabe9d, 0x59c3da1d, 0x5676cf9c, 0x152e972f, 0x6d8ac746, 0x5eb33591, 0x78b30601, 0x0ab68db0,
    0x34737bb4, 0x1b6dd168, 0x76d9750b, 0x2ddc4ff2, 0x18a610cd, 0x2bacc08c, 0x422db55f, 0x169b89b6,
    0x5274c742, 0x615535dd, 0x46ad005d, 0x4128f8dd, 0x29f5875c, 0x62c6f3ef, 0x2b3be507, 0x4a8e003f
};

WASM_EXPORT ULONG RtlUniform(PULONG Seed)
{
    return UniformMacro(Seed);
}

WASM_EXPORT ULONG RtlRandom(PULONG Seed)
{
    ULONG X = UniformMacro(Seed);
    ULONG Y = UniformMacro(Seed);
    ULONG j = Y % 128u;
    ULONG Result = RtlpRandomConstantVector[j];
    RtlpRandomConstantVector[j] = X;
    return Result;
}

WASM_EXPORT ULONG RtlRandomEx(PULONG Seed)
{
    ULONG j = RtlpRandomExAuxVarY % 128u;
    RtlpRandomExAuxVarY = RtlpRandomExConstantVector[j];
    ULONG Result = RtlpRandomExAuxVarY;
    RtlpRandomExConstantVector[j] = UniformMacro(Seed);
    return Result;
}

/* ============================================================================
 * 5. Bitmap routines (base/ntos/rtl/bitmap.c)
 * ============================================================================ */

static const UCHAR RtlpBitsClearLow[256] = {
    8,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0, 4,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0,
    5,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0, 4,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0,
    6,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0, 4,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0,
    5,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0, 4,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0,
    7,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0, 4,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0,
    5,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0, 4,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0,
    6,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0, 4,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0,
    5,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0, 4,0,1,0,2,0,1,0,3,0,1,0,2,0,1,0
};

static const UCHAR RtlpBitsClearHigh[256] = {
    8,7,6,6,5,5,5,5,4,4,4,4,4,4,4,4, 3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,
    2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2, 2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,
    1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1, 1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
    1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1, 1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0
};

static const UCHAR RtlpBitsClearTotal[256] = {
    8,7,7,6,7,6,6,5,7,6,6,5,6,5,5,4, 7,6,6,5,6,5,5,4,6,5,5,4,5,4,4,3,
    7,6,6,5,6,5,5,4,6,5,5,4,5,4,4,3, 6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2,
    7,6,6,5,6,5,5,4,6,5,5,4,5,4,4,3, 6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2,
    6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2, 5,4,4,3,4,3,3,2,4,3,3,2,3,2,2,1,
    7,6,6,5,6,5,5,4,6,5,5,4,5,4,4,3, 6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2,
    6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2, 5,4,4,3,4,3,3,2,4,3,3,2,3,2,2,1,
    6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2, 5,4,4,3,4,3,3,2,4,3,3,2,3,2,2,1,
    5,4,4,3,4,3,3,2,4,3,3,2,3,2,2,1, 4,3,3,2,3,2,2,1,3,2,2,1,2,1,1,0
};

#define BM_0123 0x00000000FFFFFFFFULL
#define BM_4567 0xFFFFFFFF00000000ULL
#define BM_01   0x000000000000FFFFULL
#define BM_23   0x00000000FFFF0000ULL
#define BM_45   0x0000FFFF00000000ULL
#define BM_67   0xFFFF000000000000ULL
#define BM_0    0x00000000000000FFULL
#define BM_1    0x000000000000FF00ULL
#define BM_2    0x0000000000FF0000ULL
#define BM_3    0x00000000FF000000ULL
#define BM_4    0x000000FF00000000ULL
#define BM_5    0x0000FF0000000000ULL
#define BM_6    0x00FF000000000000ULL
#define BM_7    0xFF00000000000000ULL

WASM_EXPORT CCHAR RtlFindMostSignificantBit(ULONGLONG Set)
{
    UCHAR bitOffset;
    if ((Set & BM_4567) != 0) {
        if ((Set & BM_67) != 0) {
            bitOffset = ((Set & BM_7) != 0) ? (7u * 8u) : (6u * 8u);
        } else {
            bitOffset = ((Set & BM_5) != 0) ? (5u * 8u) : (4u * 8u);
        }
    } else {
        if ((Set & BM_23) != 0) {
            bitOffset = ((Set & BM_3) != 0) ? (3u * 8u) : (2u * 8u);
        } else {
            if ((Set & BM_1) != 0) {
                bitOffset = 1u * 8u;
            } else {
                if (Set == 0) {
                    return -1;
                }
                bitOffset = 0u;
            }
        }
    }
    UCHAR lookup = (UCHAR)(Set >> bitOffset);
    return (CCHAR)((7u - RtlpBitsClearHigh[lookup]) + bitOffset);
}

WASM_EXPORT CCHAR RtlFindLeastSignificantBit(ULONGLONG Set)
{
    UCHAR bitOffset;
    if ((Set & BM_0123) != 0) {
        if ((Set & BM_01) != 0) {
            bitOffset = ((Set & BM_0) != 0) ? 0u : (1u * 8u);
        } else {
            bitOffset = ((Set & BM_2) != 0) ? (2u * 8u) : (3u * 8u);
        }
    } else {
        if ((Set & BM_45) != 0) {
            bitOffset = ((Set & BM_4) != 0) ? (4u * 8u) : (5u * 8u);
        } else {
            if ((Set & BM_6) != 0) {
                bitOffset = 6u * 8u;
            } else {
                if (Set == 0) {
                    return -1;
                }
                bitOffset = 7u * 8u;
            }
        }
    }
    UCHAR lookup = (UCHAR)(Set >> bitOffset);
    return (CCHAR)(RtlpBitsClearLow[lookup] + bitOffset);
}

WASM_EXPORT void RtlInitializeBitMap(PRTL_BITMAP BitMapHeader, PULONG BitMapBuffer, ULONG SizeOfBitMap)
{
    BitMapHeader->SizeOfBitMap = SizeOfBitMap;
    BitMapHeader->Buffer = BitMapBuffer;
}

WASM_EXPORT void RtlClearAllBits(PRTL_BITMAP BitMapHeader)
{
    ULONG num_longs = (BitMapHeader->SizeOfBitMap + 31u) >> 5;
    for (ULONG i = 0; i < num_longs; i++) {
        BitMapHeader->Buffer[i] = 0u;
    }
}

WASM_EXPORT void RtlSetAllBits(PRTL_BITMAP BitMapHeader)
{
    ULONG num_longs = (BitMapHeader->SizeOfBitMap + 31u) >> 5;
    for (ULONG i = 0; i < num_longs; i++) {
        BitMapHeader->Buffer[i] = 0xFFFFFFFFu;
    }
}

WASM_EXPORT void RtlSetBits(PRTL_BITMAP BitMapHeader, ULONG StartingIndex, ULONG NumberToSet)
{
    if (NumberToSet == 0u) {
        return;
    }
    for (ULONG i = 0; i < NumberToSet; i++) {
        ULONG bit = StartingIndex + i;
        BitMapHeader->Buffer[bit >> 5] |= (1u << (bit & 31u));
    }
}

WASM_EXPORT void RtlClearBits(PRTL_BITMAP BitMapHeader, ULONG StartingIndex, ULONG NumberToClear)
{
    if (NumberToClear == 0u) {
        return;
    }
    for (ULONG i = 0; i < NumberToClear; i++) {
        ULONG bit = StartingIndex + i;
        BitMapHeader->Buffer[bit >> 5] &= ~(1u << (bit & 31u));
    }
}

WASM_EXPORT BOOLEAN RtlAreBitsSet(PRTL_BITMAP BitMapHeader, ULONG StartingIndex, ULONG Length)
{
    if (Length == 0u) {
        return TRUE;
    }
    if (StartingIndex >= BitMapHeader->SizeOfBitMap ||
        Length > BitMapHeader->SizeOfBitMap - StartingIndex) {
        return FALSE;
    }
    for (ULONG i = 0; i < Length; i++) {
        ULONG bit = StartingIndex + i;
        if ((BitMapHeader->Buffer[bit >> 5] & (1u << (bit & 31u))) == 0u) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOLEAN RtlAreBitsClear(PRTL_BITMAP BitMapHeader, ULONG StartingIndex, ULONG Length)
{
    if (Length == 0u) {
        return TRUE;
    }
    if (StartingIndex >= BitMapHeader->SizeOfBitMap ||
        Length > BitMapHeader->SizeOfBitMap - StartingIndex) {
        return FALSE;
    }
    for (ULONG i = 0; i < Length; i++) {
        ULONG bit = StartingIndex + i;
        if ((BitMapHeader->Buffer[bit >> 5] & (1u << (bit & 31u))) != 0u) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT ULONG RtlNumberOfClearBits(PRTL_BITMAP BitMapHeader)
{
    ULONG size = BitMapHeader->SizeOfBitMap;
    ULONG total = 0u;
    const UCHAR *bytes = (const UCHAR *)BitMapHeader->Buffer;
    ULONG full_bytes = size >> 3;

    for (ULONG i = 0; i < full_bytes; i++) {
        total += (ULONG)RtlpBitsClearTotal[bytes[i]];
    }
    ULONG rem = size & 7u;
    if (rem != 0u) {
        UCHAR mask = (UCHAR)((1u << rem) - 1u);
        UCHAR tail = (UCHAR)((bytes[full_bytes] & mask) | (UCHAR)(~mask));
        total += (ULONG)RtlpBitsClearTotal[tail];
    }
    return total;
}

WASM_EXPORT ULONG RtlNumberOfSetBits(PRTL_BITMAP BitMapHeader)
{
    return BitMapHeader->SizeOfBitMap - RtlNumberOfClearBits(BitMapHeader);
}

WASM_EXPORT ULONG RtlFindClearBits(PRTL_BITMAP BitMapHeader, ULONG NumberToFind, ULONG HintIndex)
{
    ULONG size = BitMapHeader->SizeOfBitMap;
    if (NumberToFind > size) {
        return 0xFFFFFFFFu;
    }
    if (NumberToFind == 0u) {
        return (HintIndex < size) ? HintIndex : 0u;
    }
    ULONG start = (HintIndex < size) ? HintIndex : 0u;
    for (ULONG pass = 0; pass < 2u; pass++) {
        ULONG begin = (pass == 0u) ? start : 0u;
        ULONG end = (pass == 0u) ? size : (start + NumberToFind - 1u);
        if (end > size) {
            end = size;
        }
        ULONG run = 0u;
        for (ULONG i = begin; i < end; i++) {
            if ((BitMapHeader->Buffer[i >> 5] & (1u << (i & 31u))) == 0u) {
                run++;
                if (run == NumberToFind) {
                    return i + 1u - NumberToFind;
                }
            } else {
                run = 0u;
            }
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT ULONG RtlFindSetBits(PRTL_BITMAP BitMapHeader, ULONG NumberToFind, ULONG HintIndex)
{
    ULONG size = BitMapHeader->SizeOfBitMap;
    if (NumberToFind > size) {
        return 0xFFFFFFFFu;
    }
    if (NumberToFind == 0u) {
        return (HintIndex < size) ? HintIndex : 0u;
    }
    ULONG start = (HintIndex < size) ? HintIndex : 0u;
    for (ULONG pass = 0; pass < 2u; pass++) {
        ULONG begin = (pass == 0u) ? start : 0u;
        ULONG end = (pass == 0u) ? size : (start + NumberToFind - 1u);
        if (end > size) {
            end = size;
        }
        ULONG run = 0u;
        for (ULONG i = begin; i < end; i++) {
            if ((BitMapHeader->Buffer[i >> 5] & (1u << (i & 31u))) != 0u) {
                run++;
                if (run == NumberToFind) {
                    return i + 1u - NumberToFind;
                }
            } else {
                run = 0u;
            }
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT ULONG RtlFindClearBitsAndSet(PRTL_BITMAP BitMapHeader, ULONG NumberToFind, ULONG HintIndex)
{
    ULONG idx = RtlFindClearBits(BitMapHeader, NumberToFind, HintIndex);
    if (idx != 0xFFFFFFFFu) {
        RtlSetBits(BitMapHeader, idx, NumberToFind);
    }
    return idx;
}

WASM_EXPORT ULONG RtlFindSetBitsAndClear(PRTL_BITMAP BitMapHeader, ULONG NumberToFind, ULONG HintIndex)
{
    ULONG idx = RtlFindSetBits(BitMapHeader, NumberToFind, HintIndex);
    if (idx != 0xFFFFFFFFu) {
        RtlClearBits(BitMapHeader, idx, NumberToFind);
    }
    return idx;
}

WASM_EXPORT ULONG RtlFindLongestRunClear(PRTL_BITMAP BitMapHeader, PULONG StartingIndex)
{
    ULONG size = BitMapHeader->SizeOfBitMap;
    ULONG best_len = 0u;
    ULONG best_start = 0u;
    ULONG cur_len = 0u;
    ULONG cur_start = 0u;

    for (ULONG i = 0; i < size; i++) {
        if ((BitMapHeader->Buffer[i >> 5] & (1u << (i & 31u))) == 0u) {
            if (cur_len == 0u) {
                cur_start = i;
            }
            cur_len++;
            if (cur_len > best_len) {
                best_len = cur_len;
                best_start = cur_start;
            }
        } else {
            cur_len = 0u;
        }
    }
    if (StartingIndex != NULL) {
        *StartingIndex = best_start;
    }
    return best_len;
}

/* ============================================================================
 * 6. Counted STRING and UNICODE_STRING routines (base/ntos/rtl/string.c)
 * ============================================================================ */

WASM_EXPORT void RtlInitString(PSTRING DestinationString, PCSZ SourceString)
{
    DestinationString->Buffer = (PCHAR)SourceString;
    if (SourceString != NULL) {
        ULONG length = (ULONG)rtl_strlen(SourceString);
        DestinationString->Length = (USHORT)length;
        DestinationString->MaximumLength = (USHORT)(length + 1u);
    } else {
        DestinationString->Length = 0u;
        DestinationString->MaximumLength = 0u;
    }
}

WASM_EXPORT void RtlInitAnsiString(PANSI_STRING DestinationString, PCSZ SourceString)
{
    RtlInitString(DestinationString, SourceString);
}

WASM_EXPORT void RtlInitUnicodeString(PUNICODE_STRING DestinationString, PCWSTR SourceString)
{
    DestinationString->Buffer = (PWSTR)SourceString;
    if (SourceString != NULL) {
        ULONG length = (ULONG)(rtl_wcslen(SourceString) * sizeof(WCHAR));
        DestinationString->Length = (USHORT)length;
        DestinationString->MaximumLength = (USHORT)(length + sizeof(WCHAR));
    } else {
        DestinationString->Length = 0u;
        DestinationString->MaximumLength = 0u;
    }
}

WASM_EXPORT NTSTATUS RtlInitUnicodeStringEx(PUNICODE_STRING DestinationString, PCWSTR SourceString)
{
    if (SourceString != NULL) {
        SIZE_T length = rtl_wcslen(SourceString);
        if (length > (UNICODE_STRING_MAX_CHARS - 1u)) {
            return STATUS_NAME_TOO_LONG;
        }
        length *= sizeof(WCHAR);
        DestinationString->Length = (USHORT)length;
        DestinationString->MaximumLength = (USHORT)(length + sizeof(WCHAR));
        DestinationString->Buffer = (PWSTR)SourceString;
    } else {
        DestinationString->Length = 0u;
        DestinationString->MaximumLength = 0u;
        DestinationString->Buffer = NULL;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT void RtlCopyString(PSTRING DestinationString, const STRING *SourceString)
{
    if (SourceString != NULL) {
        USHORT n = SourceString->Length;
        if (n > DestinationString->MaximumLength) {
            n = DestinationString->MaximumLength;
        }
        DestinationString->Length = n;
        for (USHORT i = 0; i < n; i++) {
            DestinationString->Buffer[i] = SourceString->Buffer[i];
        }
    } else {
        DestinationString->Length = 0u;
    }
}

WASM_EXPORT void RtlCopyUnicodeString(PUNICODE_STRING DestinationString, PCUNICODE_STRING SourceString)
{
    if (SourceString != NULL) {
        USHORT n = SourceString->Length;
        if (n > DestinationString->MaximumLength) {
            n = DestinationString->MaximumLength;
        }
        USHORT count = n / sizeof(WCHAR);
        DestinationString->Length = (USHORT)(count * sizeof(WCHAR));
        for (USHORT i = 0; i < count; i++) {
            DestinationString->Buffer[i] = SourceString->Buffer[i];
        }
        if (DestinationString->Length < DestinationString->MaximumLength) {
            DestinationString->Buffer[count] = UNICODE_NULL;
        }
    } else {
        DestinationString->Length = 0u;
    }
}

WASM_EXPORT CHAR RtlUpperChar(CHAR Character)
{
    if (Character <= 'z' && Character >= 'a') {
        return (CHAR)(Character ^ 0x20);
    }
    return Character;
}

WASM_EXPORT LONG RtlCompareString(const STRING *String1, const STRING *String2, BOOLEAN CaseInSensitive)
{
    const UCHAR *s1 = (const UCHAR *)String1->Buffer;
    const UCHAR *s2 = (const UCHAR *)String2->Buffer;
    LONG n1 = (LONG)String1->Length;
    LONG n2 = (LONG)String2->Length;
    LONG limit = (n1 <= n2) ? n1 : n2;

    if (CaseInSensitive) {
        for (LONG i = 0; i < limit; i++) {
            UCHAR c1 = s1[i];
            UCHAR c2 = s2[i];
            if (c1 != c2) {
                c1 = (UCHAR)RtlUpperChar((CHAR)c1);
                c2 = (UCHAR)RtlUpperChar((CHAR)c2);
                if (c1 != c2) {
                    return (LONG)c1 - (LONG)c2;
                }
            }
        }
    } else {
        for (LONG i = 0; i < limit; i++) {
            if (s1[i] != s2[i]) {
                return (LONG)s1[i] - (LONG)s2[i];
            }
        }
    }
    return n1 - n2;
}

WASM_EXPORT BOOLEAN RtlEqualString(const STRING *String1, const STRING *String2, BOOLEAN CaseInSensitive)
{
    if (String1->Length != String2->Length) {
        return FALSE;
    }
    return (RtlCompareString(String1, String2, CaseInSensitive) == 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN RtlPrefixString(const STRING *String1, const STRING *String2, BOOLEAN CaseInSensitive)
{
    USHORT n = String1->Length;
    if (String2->Length < n) {
        return FALSE;
    }
    const UCHAR *s1 = (const UCHAR *)String1->Buffer;
    const UCHAR *s2 = (const UCHAR *)String2->Buffer;
    if (CaseInSensitive) {
        for (USHORT i = 0; i < n; i++) {
            UCHAR c1 = s1[i];
            UCHAR c2 = s2[i];
            if (c1 != c2 && RtlUpperChar((CHAR)c1) != RtlUpperChar((CHAR)c2)) {
                return FALSE;
            }
        }
    } else {
        for (USHORT i = 0; i < n; i++) {
            if (s1[i] != s2[i]) {
                return FALSE;
            }
        }
    }
    return TRUE;
}

WASM_EXPORT LONG RtlCompareUnicodeString(PCUNICODE_STRING String1, PCUNICODE_STRING String2, BOOLEAN CaseInSensitive)
{
    const WCHAR *s1 = String1->Buffer;
    const WCHAR *s2 = String2->Buffer;
    LONG n1 = (LONG)(String1->Length / sizeof(WCHAR));
    LONG n2 = (LONG)(String2->Length / sizeof(WCHAR));
    LONG limit = (n1 <= n2) ? n1 : n2;

    if (CaseInSensitive) {
        for (LONG i = 0; i < limit; i++) {
            WCHAR c1 = s1[i];
            WCHAR c2 = s2[i];
            if (c1 != c2) {
                c1 = rtl_upcase_ascii(c1);
                c2 = rtl_upcase_ascii(c2);
                if (c1 != c2) {
                    return (LONG)c1 - (LONG)c2;
                }
            }
        }
    } else {
        for (LONG i = 0; i < limit; i++) {
            if (s1[i] != s2[i]) {
                return (LONG)s1[i] - (LONG)s2[i];
            }
        }
    }
    return n1 - n2;
}

WASM_EXPORT BOOLEAN RtlEqualUnicodeString(PCUNICODE_STRING String1, PCUNICODE_STRING String2, BOOLEAN CaseInSensitive)
{
    if (String1->Length != String2->Length) {
        return FALSE;
    }
    return (RtlCompareUnicodeString(String1, String2, CaseInSensitive) == 0) ? TRUE : FALSE;
}

WASM_EXPORT BOOLEAN RtlPrefixUnicodeString(PCUNICODE_STRING String1, PCUNICODE_STRING String2, BOOLEAN CaseInSensitive)
{
    USHORT n = String1->Length / sizeof(WCHAR);
    USHORT n2 = String2->Length / sizeof(WCHAR);
    if (n2 < n) {
        return FALSE;
    }
    const WCHAR *s1 = String1->Buffer;
    const WCHAR *s2 = String2->Buffer;
    if (CaseInSensitive) {
        for (USHORT i = 0; i < n; i++) {
            WCHAR c1 = s1[i];
            WCHAR c2 = s2[i];
            if (c1 != c2 && rtl_upcase_ascii(c1) != rtl_upcase_ascii(c2)) {
                return FALSE;
            }
        }
    } else {
        for (USHORT i = 0; i < n; i++) {
            if (s1[i] != s2[i]) {
                return FALSE;
            }
        }
    }
    return TRUE;
}

WASM_EXPORT NTSTATUS RtlAppendStringToString(PSTRING Destination, const STRING *Source)
{
    USHORT n = Source->Length;
    if (n != 0u) {
        if ((ULONG)n + (ULONG)Destination->Length > (ULONG)Destination->MaximumLength) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        for (USHORT i = 0; i < n; i++) {
            Destination->Buffer[Destination->Length + i] = Source->Buffer[i];
        }
        Destination->Length = (USHORT)(Destination->Length + n);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlAppendAsciizToString(PSTRING Destination, PCSZ Source)
{
    if (Source != NULL) {
        SIZE_T n = rtl_strlen(Source);
        if (n + (SIZE_T)Destination->Length > (SIZE_T)Destination->MaximumLength) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        for (SIZE_T i = 0; i < n; i++) {
            Destination->Buffer[Destination->Length + i] = Source[i];
        }
        Destination->Length = (USHORT)(Destination->Length + n);
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlAppendUnicodeStringToString(PUNICODE_STRING Destination, PCUNICODE_STRING Source)
{
    USHORT n = Source->Length;
    if (n != 0u) {
        if ((ULONG)n + (ULONG)Destination->Length > (ULONG)Destination->MaximumLength) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        USHORT dst_chars = Destination->Length / sizeof(WCHAR);
        USHORT src_chars = n / sizeof(WCHAR);
        for (USHORT i = 0; i < src_chars; i++) {
            Destination->Buffer[dst_chars + i] = Source->Buffer[i];
        }
        Destination->Length = (USHORT)(Destination->Length + n);
        if (Destination->Length < Destination->MaximumLength) {
            Destination->Buffer[dst_chars + src_chars] = UNICODE_NULL;
        }
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlAppendUnicodeToString(PUNICODE_STRING Destination, PCWSTR Source)
{
    if (Source != NULL) {
        SIZE_T n = rtl_wcslen(Source) * sizeof(WCHAR);
        if (n + (SIZE_T)Destination->Length > (SIZE_T)Destination->MaximumLength) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        USHORT dst_chars = Destination->Length / sizeof(WCHAR);
        USHORT src_chars = (USHORT)(n / sizeof(WCHAR));
        for (USHORT i = 0; i < src_chars; i++) {
            Destination->Buffer[dst_chars + i] = Source[i];
        }
        Destination->Length = (USHORT)(Destination->Length + n);
        if (Destination->Length < Destination->MaximumLength) {
            Destination->Buffer[dst_chars + src_chars] = UNICODE_NULL;
        }
    }
    return STATUS_SUCCESS;
}

/* ============================================================================
 * 7. Integer / text conversions (base/ntos/rtl/cnvint.c)
 * ============================================================================ */

static const CHAR RtlpIntegerChars[16] = {
    '0','1','2','3','4','5','6','7','8','9','A','B','C','D','E','F'
};

static const WCHAR RtlpIntegerWChars[16] = {
    L'0',L'1',L'2',L'3',L'4',L'5',L'6',L'7',
    L'8',L'9',L'A',L'B',L'C',L'D',L'E',L'F'
};

WASM_EXPORT NTSTATUS RtlIntegerToChar(ULONG Value, ULONG Base, LONG OutputLength, PSZ String)
{
    CHAR Result[33];
    CHAR *s = &Result[32];
    ULONG Shift = 0u;
    ULONG Mask = 0u;

    switch (Base) {
        case 16u: Shift = 4u; break;
        case 8u:  Shift = 3u; break;
        case 2u:  Shift = 1u; break;
        case 0u:  Base = 10u; /* fall through */
        case 10u: Shift = 0u; break;
        default:  return STATUS_INVALID_PARAMETER;
    }

    if (Shift != 0u) {
        Mask = 0xFu >> (4u - Shift);
    }

    *s = '\0';
    do {
        ULONG Digit;
        if (Shift != 0u) {
            Digit = Value & Mask;
            Value >>= Shift;
        } else {
            Digit = Value % Base;
            Value /= Base;
        }
        *--s = RtlpIntegerChars[Digit];
    } while (Value != 0u);

    ULONG Length = (ULONG)(&Result[32] - s);
    if (OutputLength < 0) {
        OutputLength = -OutputLength;
        while ((LONG)Length < OutputLength) {
            *--s = '0';
            Length++;
        }
    }

    if ((LONG)Length > OutputLength) {
        return STATUS_BUFFER_OVERFLOW;
    }
    for (ULONG i = 0; i < Length; i++) {
        String[i] = s[i];
    }
    if ((LONG)Length < OutputLength) {
        String[Length] = '\0';
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlCharToInteger(PCSZ String, ULONG Base, PULONG Value)
{
    CHAR c, Sign;
    ULONG Result = 0u, Shift = 0u;

    while ((Sign = *String++) <= ' ') {
        if (!*String) {
            String--;
            break;
        }
    }

    c = Sign;
    if (c == '-' || c == '+') {
        c = *String++;
    }

    if (Base == 0u) {
        Base = 10u;
        Shift = 0u;
        if (c == '0') {
            c = *String++;
            if (c == 'x') {
                Base = 16u; Shift = 4u;
            } else if (c == 'o') {
                Base = 8u; Shift = 3u;
            } else if (c == 'b') {
                Base = 2u; Shift = 1u;
            } else {
                String--;
            }
            c = *String++;
        }
    } else {
        switch (Base) {
            case 16u: Shift = 4u; break;
            case 8u:  Shift = 3u; break;
            case 2u:  Shift = 1u; break;
            case 10u: Shift = 0u; break;
            default:  return STATUS_INVALID_PARAMETER;
        }
    }

    while (c != '\0') {
        ULONG Digit;
        if (c >= '0' && c <= '9') {
            Digit = (ULONG)(c - '0');
        } else if (c >= 'A' && c <= 'F') {
            Digit = (ULONG)(c - 'A' + 10);
        } else if (c >= 'a' && c <= 'f') {
            Digit = (ULONG)(c - 'a' + 10);
        } else {
            break;
        }
        if (Digit >= Base) {
            break;
        }
        Result = (Shift == 0u) ? ((Base * Result) + Digit) : ((Result << Shift) | Digit);
        c = *String++;
    }

    if (Sign == '-') {
        Result = (ULONG)(-(LONG)Result);
    }
    *Value = Result;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlUnicodeStringToInteger(PCUNICODE_STRING String, ULONG Base, PULONG Value)
{
    PCWSTR s = String->Buffer;
    ULONG nChars = String->Length / sizeof(WCHAR);
    WCHAR c = 0, Sign = 0;
    ULONG Result = 0u, Shift = 0u;

    while (nChars-- && (Sign = *s++) <= (WCHAR)' ') {
        if (!nChars) {
            Sign = UNICODE_NULL;
            break;
        }
    }

    c = Sign;
    if (c == L'-' || c == L'+') {
        if (nChars) {
            nChars--;
            c = *s++;
        } else {
            c = UNICODE_NULL;
        }
    }

    if (Base == 0u) {
        Base = 10u;
        Shift = 0u;
        if (c == L'0') {
            if (nChars) {
                nChars--;
                c = *s++;
                if (c == L'x') {
                    Base = 16u; Shift = 4u;
                } else if (c == L'o') {
                    Base = 8u; Shift = 3u;
                } else if (c == L'b') {
                    Base = 2u; Shift = 1u;
                } else {
                    nChars++;
                    s--;
                }
            }
            if (nChars) {
                nChars--;
                c = *s++;
            } else {
                c = UNICODE_NULL;
            }
        }
    } else {
        switch (Base) {
            case 16u: Shift = 4u; break;
            case 8u:  Shift = 3u; break;
            case 2u:  Shift = 1u; break;
            case 10u: Shift = 0u; break;
            default:  return STATUS_INVALID_PARAMETER;
        }
    }

    while (c != UNICODE_NULL) {
        ULONG Digit;
        if (c >= L'0' && c <= L'9') {
            Digit = (ULONG)(c - L'0');
        } else if (c >= L'A' && c <= L'F') {
            Digit = (ULONG)(c - L'A' + 10);
        } else if (c >= L'a' && c <= L'f') {
            Digit = (ULONG)(c - L'a' + 10);
        } else {
            break;
        }
        if (Digit >= Base) {
            break;
        }
        Result = (Shift == 0u) ? ((Base * Result) + Digit) : ((Result << Shift) | Digit);
        if (!nChars) {
            break;
        }
        nChars--;
        c = *s++;
    }

    if (Sign == L'-') {
        Result = (ULONG)(-(LONG)Result);
    }
    *Value = Result;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlIntegerToUnicodeString(ULONG Value, ULONG Base, PUNICODE_STRING String)
{
    WCHAR Result[33];
    WCHAR *s = &Result[32];
    ULONG Shift = 0u, Mask = 0u;

    switch (Base) {
        case 16u: Shift = 4u; break;
        case 8u:  Shift = 3u; break;
        case 2u:  Shift = 1u; break;
        case 0u:  Base = 10u; /* fall through */
        case 10u: Shift = 0u; break;
        default:  return STATUS_INVALID_PARAMETER;
    }

    if (Shift != 0u) {
        Mask = 0xFu >> (4u - Shift);
    }

    *s = L'\0';
    do {
        ULONG Digit;
        if (Shift != 0u) {
            Digit = Value & Mask;
            Value >>= Shift;
        } else {
            Digit = Value % Base;
            Value /= Base;
        }
        *--s = RtlpIntegerWChars[Digit];
    } while (Value != 0u);

    ULONG chars = (ULONG)(&Result[32] - s);
    ULONG max_chars = String->MaximumLength / sizeof(WCHAR);
    if (chars > max_chars) {
        return STATUS_BUFFER_OVERFLOW;
    }
    for (ULONG i = 0; i < chars; i++) {
        String->Buffer[i] = s[i];
    }
    String->Length = (USHORT)(chars * sizeof(WCHAR));
    if (chars < max_chars) {
        String->Buffer[chars] = UNICODE_NULL;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlLargeIntegerToChar(const ULARGE_INTEGER *Value, ULONG Base, LONG OutputLength, PSZ String)
{
    CHAR Result[65];
    CHAR *s = &Result[64];
    ULONGLONG v = Value->QuadPart;
    ULONG Shift = 0u;
    ULONGLONG Mask = 0u;

    switch (Base) {
        case 16u: Shift = 4u; break;
        case 8u:  Shift = 3u; break;
        case 2u:  Shift = 1u; break;
        case 0u:  Base = 10u; /* fall through */
        case 10u: Shift = 0u; break;
        default:  return STATUS_INVALID_PARAMETER;
    }

    if (Shift != 0u) {
        Mask = (ULONGLONG)(0xFu >> (4u - Shift));
    }

    *s = '\0';
    do {
        ULONG Digit;
        if (Shift != 0u) {
            Digit = (ULONG)(v & Mask);
            v >>= Shift;
        } else {
            Digit = (ULONG)(v % (ULONGLONG)Base);
            v /= (ULONGLONG)Base;
        }
        *--s = RtlpIntegerChars[Digit];
    } while (v != 0ULL);

    ULONG Length = (ULONG)(&Result[64] - s);
    if (OutputLength < 0) {
        OutputLength = -OutputLength;
        while ((LONG)Length < OutputLength) {
            *--s = '0';
            Length++;
        }
    }

    if ((LONG)Length > OutputLength) {
        return STATUS_BUFFER_OVERFLOW;
    }
    for (ULONG i = 0; i < Length; i++) {
        String[i] = s[i];
    }
    if ((LONG)Length < OutputLength) {
        String[Length] = '\0';
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlInt64ToUnicodeString(ULONGLONG Value, ULONG Base, PUNICODE_STRING String)
{
    WCHAR Result[65];
    WCHAR *s = &Result[64];
    ULONG Shift = 0u;
    ULONGLONG Mask = 0u;

    switch (Base) {
        case 16u: Shift = 4u; break;
        case 8u:  Shift = 3u; break;
        case 2u:  Shift = 1u; break;
        case 0u:  Base = 10u; /* fall through */
        case 10u: Shift = 0u; break;
        default:  return STATUS_INVALID_PARAMETER;
    }

    if (Shift != 0u) {
        Mask = (ULONGLONG)(0xFu >> (4u - Shift));
    }

    *s = L'\0';
    do {
        ULONG Digit;
        if (Shift != 0u) {
            Digit = (ULONG)(Value & Mask);
            Value >>= Shift;
        } else {
            Digit = (ULONG)(Value % (ULONGLONG)Base);
            Value /= (ULONGLONG)Base;
        }
        *--s = RtlpIntegerWChars[Digit];
    } while (Value != 0ULL);

    ULONG chars = (ULONG)(&Result[64] - s);
    ULONG max_chars = String->MaximumLength / sizeof(WCHAR);
    if (chars > max_chars) {
        return STATUS_BUFFER_OVERFLOW;
    }
    for (ULONG i = 0; i < chars; i++) {
        String->Buffer[i] = s[i];
    }
    String->Length = (USHORT)(chars * sizeof(WCHAR));
    if (chars < max_chars) {
        String->Buffer[chars] = UNICODE_NULL;
    }
    return STATUS_SUCCESS;
}

/* ============================================================================
 * 8. Epoch time conversions (base/ntos/rtl/time.c)
 * ============================================================================ */

static const ULONGLONG SecondsToStartOf1970 = 0x00000002b6109100ULL;
static const ULONGLONG SecondsToStartOf1980 = 0x00000002c8df3700ULL;
static const ULONGLONG TicksPerSecond = 10000000ULL;

WASM_EXPORT BOOLEAN RtlTimeToSecondsSince1980(const LARGE_INTEGER *Time, PULONG ElapsedSeconds)
{
    ULONGLONG seconds = ((ULONGLONG)Time->QuadPart) / TicksPerSecond;
    if (seconds < SecondsToStartOf1980) {
        return FALSE;
    }
    seconds -= SecondsToStartOf1980;
    if ((seconds >> 32) != 0ULL) {
        return FALSE;
    }
    *ElapsedSeconds = (ULONG)seconds;
    return TRUE;
}

WASM_EXPORT void RtlSecondsSince1980ToTime(ULONG ElapsedSeconds, PLARGE_INTEGER Time)
{
    ULONGLONG seconds = (ULONGLONG)ElapsedSeconds + SecondsToStartOf1980;
    Time->QuadPart = (LONGLONG)(seconds * TicksPerSecond);
}

WASM_EXPORT BOOLEAN RtlTimeToSecondsSince1970(const LARGE_INTEGER *Time, PULONG ElapsedSeconds)
{
    ULONGLONG seconds = ((ULONGLONG)Time->QuadPart) / TicksPerSecond;
    if (seconds < SecondsToStartOf1970) {
        return FALSE;
    }
    seconds -= SecondsToStartOf1970;
    if ((seconds >> 32) != 0ULL) {
        return FALSE;
    }
    *ElapsedSeconds = (ULONG)seconds;
    return TRUE;
}

WASM_EXPORT void RtlSecondsSince1970ToTime(ULONG ElapsedSeconds, PLARGE_INTEGER Time)
{
    ULONGLONG seconds = (ULONGLONG)ElapsedSeconds + SecondsToStartOf1970;
    Time->QuadPart = (LONGLONG)(seconds * TicksPerSecond);
}
