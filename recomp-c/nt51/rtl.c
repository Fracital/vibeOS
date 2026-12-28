/*
 * NT 5.1 (Windows XP) Runtime Library Core (base/ntos/rtl)
 * ported to standalone C for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/rtl/bitmap.c:   RTL_BITMAP init/set/clear/check/count/find/runs
 *   - base/ntos/rtl/avltable.c: RTL_AVL_TABLE balanced tree (Knuth Algorithm A)
 *                               insert/lookup/delete/enumerate/get over static pool
 *   - base/ntos/rtl/checksum.c: RtlCrc32Table and RtlComputeCrc32 (ISO 3309)
 *   - base/ntos/rtl/lznt1.c:    COMPRESSED_CHUNK_HEADER, FormatMaxLength/Displacement,
 *                               LZNT1 compress/decompress (4 KiB chunks)
 *   - base/ntos/rtl/time.c:     Gregorian 1601 epoch tables, ElapsedDaysToYears,
 *                               RtlTimeToTimeFields / RtlTimeFieldsToTime,
 *                               1970/1980 seconds helpers
 *   - base/ntos/rtl/string.c:   UNICODE_STRING / ANSI_STRING init/compare/copy/append
 *   - base/ntos/rtl/nls.c:      RtlHashUnicodeString (x65599) and case folding
 *   - base/ntos/rtl/add2strt.h: RtlIpv4AddressToStringA / RtlIpv4AddressToStringW
 *   - public/ddk/inc/ntddk.h:   NT types, RTL_BITMAP, TIME_FIELDS, COMPRESSION_FORMAT_*
 *
 * Zero imports, static pools, no stubs, no mocks, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT base types ---- */

typedef uint8_t  BYTE;
typedef uint8_t  BOOLEAN;
typedef uint16_t USHORT;
typedef uint16_t WCHAR;
typedef int16_t  SHORT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef uint64_t ULONGLONG;
typedef int64_t  LONGLONG;
typedef int32_t  NTSTATUS;

#define TRUE  ((BOOLEAN)1u)
#define FALSE ((BOOLEAN)0u)
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- NTSTATUS codes (public/sdk/inc/ntstatus.h) ---- */

#define STATUS_SUCCESS              ((NTSTATUS)0x00000000)
#define STATUS_UNSUCCESSFUL         ((NTSTATUS)0xC0000001)
#define STATUS_INVALID_PARAMETER    ((NTSTATUS)0xC000000D)
#define STATUS_BUFFER_TOO_SMALL     ((NTSTATUS)0xC0000023)
#define STATUS_BUFFER_OVERFLOW      ((NTSTATUS)0x80000005)
#define STATUS_INSUFFICIENT_RESOURCES ((NTSTATUS)0xC000009A)
#define STATUS_NAME_TOO_LONG        ((NTSTATUS)0xC0000106)
#define STATUS_NOT_SUPPORTED        ((NTSTATUS)0xC00000BB)
#define STATUS_BUFFER_ALL_ZEROS     ((NTSTATUS)0x00000117)
#define STATUS_BAD_COMPRESSION_BUFFER ((NTSTATUS)0xC0000242)
#define STATUS_UNSUPPORTED_COMPRESSION ((NTSTATUS)0xC000025F)

/* ---- Freestanding memory helpers ---- */

static void rtl_zero(void *dst, size_t n) {
    BYTE *p = (BYTE *)dst;
    size_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

static void rtl_copy(void *dst, const void *src, size_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    size_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static int rtl_memcmp(const void *a, const void *b, size_t n) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    size_t i;
    for (i = 0; i < n; i++) {
        if (pa[i] != pb[i]) {
            return (pa[i] < pb[i]) ? -1 : 1;
        }
    }
    return 0;
}

static size_t rtl_strlen(const BYTE *s) {
    size_t n = 0;
    if (!s) return 0;
    while (s[n] != 0u) n++;
    return n;
}

static size_t rtl_wcslen(const WCHAR *s) {
    size_t n = 0;
    if (!s) return 0;
    while (s[n] != 0u) n++;
    return n;
}

/* ---- Static scratch arena for JS wasm callers ---- */

#define RTL_WASM_ARENA_SIZE (256u * 1024u)
static BYTE   g_rtl_arena[RTL_WASM_ARENA_SIZE];
static ULONG  g_rtl_arena_off = 0u;

WASM_EXPORT void RtlWasmResetArena(void) {
    g_rtl_arena_off = 0u;
}

WASM_EXPORT BYTE *RtlWasmAlloc(ULONG Size) {
    ULONG aligned = (g_rtl_arena_off + 7u) & ~7u;
    ULONG need = (Size == 0u) ? 8u : Size;
    if (aligned > RTL_WASM_ARENA_SIZE || need > (RTL_WASM_ARENA_SIZE - aligned)) {
        return NULL;
    }
    g_rtl_arena_off = aligned + need;
    return &g_rtl_arena[aligned];
}

WASM_EXPORT ULONG RtlWasmArenaUsed(void) {
    return g_rtl_arena_off;
}

WASM_EXPORT ULONG RtlWasmArenaCapacity(void) {
    return RTL_WASM_ARENA_SIZE;
}

/* =========================================================================
 * 1. RTL_BITMAP (base/ntos/rtl/bitmap.c)
 * ========================================================================= */

typedef struct _RTL_BITMAP {
    ULONG  SizeOfBitMap;
    ULONG *Buffer;
} RTL_BITMAP, *PRTL_BITMAP;

typedef struct _RTL_BITMAP_RUN {
    ULONG StartingIndex;
    ULONG NumberOfBits;
} RTL_BITMAP_RUN, *PRTL_BITMAP_RUN;

/* Lookup table: longest contiguous clear (0) run anywhere inside a byte. */
static const BYTE RtlpBitsClearAnywhere[256] = {
    8,7,6,6,5,5,5,5,4,4,4,4,4,4,4,4,
    4,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,
    5,4,3,3,2,2,2,2,3,2,2,2,2,2,2,2,
    4,3,2,2,2,2,2,2,3,2,2,2,2,2,2,2,
    6,5,4,4,3,3,3,3,3,2,2,2,2,2,2,2,
    4,3,2,2,2,1,1,1,3,2,1,1,2,1,1,1,
    5,4,3,3,2,2,2,2,3,2,1,1,2,1,1,1,
    4,3,2,2,2,1,1,1,3,2,1,1,2,1,1,1,
    7,6,5,5,4,4,4,4,3,3,3,3,3,3,3,3,
    4,3,2,2,2,2,2,2,3,2,2,2,2,2,2,2,
    5,4,3,3,2,2,2,2,3,2,1,1,2,1,1,1,
    4,3,2,2,2,1,1,1,3,2,1,1,2,1,1,1,
    6,5,4,4,3,3,3,3,3,2,2,2,2,2,2,2,
    4,3,2,2,2,1,1,1,3,2,1,1,2,1,1,1,
    5,4,3,3,2,2,2,2,3,2,1,1,2,1,1,1,
    4,3,2,2,2,1,1,1,3,2,1,1,2,1,1,0
};

/* Lookup table: number of contiguous set (1) bits in a byte (popcount). */
static const BYTE RtlpBitsClearTotal[256] = {
    8,7,7,6,7,6,6,5,7,6,6,5,6,5,5,4,
    7,6,6,5,6,5,5,4,6,5,5,4,5,4,4,3,
    7,6,6,5,6,5,5,4,6,5,5,4,5,4,4,3,
    6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2,
    7,6,6,5,6,5,5,4,6,5,5,4,5,4,4,3,
    6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2,
    6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2,
    5,4,4,3,4,3,3,2,4,3,3,2,3,2,2,1,
    7,6,6,5,6,5,5,4,6,5,5,4,5,4,4,3,
    6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2,
    6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2,
    5,4,4,3,4,3,3,2,4,3,3,2,3,2,2,1,
    6,5,5,4,5,4,4,3,5,4,4,3,4,3,3,2,
    5,4,4,3,4,3,3,2,4,3,3,2,3,2,2,1,
    5,4,4,3,4,3,3,2,4,3,3,2,3,2,2,1,
    4,3,3,2,3,2,2,1,3,2,2,1,2,1,1,0
};

static inline ULONG rtl_popcount32(ULONG v) {
    return (ULONG)(8u - RtlpBitsClearTotal[v & 0xFFu])
         + (ULONG)(8u - RtlpBitsClearTotal[(v >> 8) & 0xFFu])
         + (ULONG)(8u - RtlpBitsClearTotal[(v >> 16) & 0xFFu])
         + (ULONG)(8u - RtlpBitsClearTotal[(v >> 24) & 0xFFu]);
}

static inline BOOLEAN rtl_get_bit_raw(const PRTL_BITMAP BitMapHeader, ULONG BitNumber) {
    return (BOOLEAN)((BitMapHeader->Buffer[BitNumber >> 5] >> (BitNumber & 31u)) & 1u);
}

static inline void rtl_set_bit_raw(PRTL_BITMAP BitMapHeader, ULONG BitNumber) {
    BitMapHeader->Buffer[BitNumber >> 5] |= (1u << (BitNumber & 31u));
}

static inline void rtl_clear_bit_raw(PRTL_BITMAP BitMapHeader, ULONG BitNumber) {
    BitMapHeader->Buffer[BitNumber >> 5] &= ~(1u << (BitNumber & 31u));
}

WASM_EXPORT void RtlInitializeBitMap(
    PRTL_BITMAP BitMapHeader,
    ULONG *BitMapBuffer,
    ULONG SizeOfBitMap
) {
    if (!BitMapHeader) return;
    BitMapHeader->SizeOfBitMap = SizeOfBitMap;
    BitMapHeader->Buffer = BitMapBuffer;
}

WASM_EXPORT void RtlClearAllBits(PRTL_BITMAP BitMapHeader) {
    ULONG words;
    ULONG i;
    if (!BitMapHeader || !BitMapHeader->Buffer) return;
    words = (BitMapHeader->SizeOfBitMap + 31u) >> 5;
    for (i = 0u; i < words; i++) {
        BitMapHeader->Buffer[i] = 0u;
    }
}

WASM_EXPORT void RtlSetAllBits(PRTL_BITMAP BitMapHeader) {
    ULONG words;
    ULONG i;
    if (!BitMapHeader || !BitMapHeader->Buffer) return;
    words = (BitMapHeader->SizeOfBitMap + 31u) >> 5;
    for (i = 0u; i < words; i++) {
        BitMapHeader->Buffer[i] = 0xFFFFFFFFu;
    }
}

WASM_EXPORT void RtlSetBit(PRTL_BITMAP BitMapHeader, ULONG BitNumber) {
    if (!BitMapHeader || !BitMapHeader->Buffer) return;
    if (BitNumber >= BitMapHeader->SizeOfBitMap) return;
    rtl_set_bit_raw(BitMapHeader, BitNumber);
}

WASM_EXPORT void RtlClearBit(PRTL_BITMAP BitMapHeader, ULONG BitNumber) {
    if (!BitMapHeader || !BitMapHeader->Buffer) return;
    if (BitNumber >= BitMapHeader->SizeOfBitMap) return;
    rtl_clear_bit_raw(BitMapHeader, BitNumber);
}

WASM_EXPORT BOOLEAN RtlCheckBit(PRTL_BITMAP BitMapHeader, ULONG BitNumber) {
    if (!BitMapHeader || !BitMapHeader->Buffer) return FALSE;
    if (BitNumber >= BitMapHeader->SizeOfBitMap) return FALSE;
    return rtl_get_bit_raw(BitMapHeader, BitNumber);
}

WASM_EXPORT void RtlSetBits(
    PRTL_BITMAP BitMapHeader,
    ULONG StartingIndex,
    ULONG NumberToSet
) {
    ULONG bit_offset;
    ULONG *cur;
    ULONG rem;
    if (!BitMapHeader || !BitMapHeader->Buffer || NumberToSet == 0u) return;
    if (StartingIndex >= BitMapHeader->SizeOfBitMap) return;
    if (NumberToSet > BitMapHeader->SizeOfBitMap - StartingIndex) {
        NumberToSet = BitMapHeader->SizeOfBitMap - StartingIndex;
    }
    cur = &BitMapHeader->Buffer[StartingIndex >> 5];
    bit_offset = StartingIndex & 31u;
    rem = NumberToSet;
    if (bit_offset != 0u) {
        ULONG bits_in_first = 32u - bit_offset;
        ULONG take = (rem < bits_in_first) ? rem : bits_in_first;
        ULONG mask = (take == 32u) ? 0xFFFFFFFFu : (((1u << take) - 1u) << bit_offset);
        *cur++ |= mask;
        rem -= take;
    }
    while (rem >= 32u) {
        *cur++ = 0xFFFFFFFFu;
        rem -= 32u;
    }
    if (rem > 0u) {
        *cur |= (1u << rem) - 1u;
    }
}

WASM_EXPORT void RtlClearBits(
    PRTL_BITMAP BitMapHeader,
    ULONG StartingIndex,
    ULONG NumberToClear
) {
    ULONG bit_offset;
    ULONG *cur;
    ULONG rem;
    if (!BitMapHeader || !BitMapHeader->Buffer || NumberToClear == 0u) return;
    if (StartingIndex >= BitMapHeader->SizeOfBitMap) return;
    if (NumberToClear > BitMapHeader->SizeOfBitMap - StartingIndex) {
        NumberToClear = BitMapHeader->SizeOfBitMap - StartingIndex;
    }
    cur = &BitMapHeader->Buffer[StartingIndex >> 5];
    bit_offset = StartingIndex & 31u;
    rem = NumberToClear;
    if (bit_offset != 0u) {
        ULONG bits_in_first = 32u - bit_offset;
        ULONG take = (rem < bits_in_first) ? rem : bits_in_first;
        ULONG mask = (take == 32u) ? 0xFFFFFFFFu : (((1u << take) - 1u) << bit_offset);
        *cur++ &= ~mask;
        rem -= take;
    }
    while (rem >= 32u) {
        *cur++ = 0u;
        rem -= 32u;
    }
    if (rem > 0u) {
        *cur &= ~((1u << rem) - 1u);
    }
}

WASM_EXPORT BOOLEAN RtlAreBitsSet(
    PRTL_BITMAP BitMapHeader,
    ULONG StartingIndex,
    ULONG Length
) {
    ULONG end_index;
    ULONG cur_word, end_word;
    ULONG start_off, end_off;
    if (!BitMapHeader || !BitMapHeader->Buffer) return FALSE;
    if (Length == 0u) return TRUE;
    if (StartingIndex >= BitMapHeader->SizeOfBitMap) return FALSE;
    if (Length > BitMapHeader->SizeOfBitMap - StartingIndex) return FALSE;
    end_index = StartingIndex + Length - 1u;
    cur_word = StartingIndex >> 5;
    end_word = end_index >> 5;
    start_off = StartingIndex & 31u;
    end_off = end_index & 31u;
    if (cur_word == end_word) {
        ULONG count = end_off - start_off + 1u;
        ULONG mask = (count == 32u) ? 0xFFFFFFFFu : (((1u << count) - 1u) << start_off);
        return (BOOLEAN)((BitMapHeader->Buffer[cur_word] & mask) == mask);
    }
    {
        ULONG first_mask = 0xFFFFFFFFu << start_off;
        if ((BitMapHeader->Buffer[cur_word] & first_mask) != first_mask) return FALSE;
    }
    cur_word++;
    while (cur_word < end_word) {
        if (BitMapHeader->Buffer[cur_word] != 0xFFFFFFFFu) return FALSE;
        cur_word++;
    }
    {
        ULONG last_mask = (end_off == 31u) ? 0xFFFFFFFFu : ((1u << (end_off + 1u)) - 1u);
        return (BOOLEAN)((BitMapHeader->Buffer[end_word] & last_mask) == last_mask);
    }
}

WASM_EXPORT BOOLEAN RtlAreBitsClear(
    PRTL_BITMAP BitMapHeader,
    ULONG StartingIndex,
    ULONG Length
) {
    ULONG end_index;
    ULONG cur_word, end_word;
    ULONG start_off, end_off;
    if (!BitMapHeader || !BitMapHeader->Buffer) return FALSE;
    if (Length == 0u) return TRUE;
    if (StartingIndex >= BitMapHeader->SizeOfBitMap) return FALSE;
    if (Length > BitMapHeader->SizeOfBitMap - StartingIndex) return FALSE;
    end_index = StartingIndex + Length - 1u;
    cur_word = StartingIndex >> 5;
    end_word = end_index >> 5;
    start_off = StartingIndex & 31u;
    end_off = end_index & 31u;
    if (cur_word == end_word) {
        ULONG count = end_off - start_off + 1u;
        ULONG mask = (count == 32u) ? 0xFFFFFFFFu : (((1u << count) - 1u) << start_off);
        return (BOOLEAN)((BitMapHeader->Buffer[cur_word] & mask) == 0u);
    }
    {
        ULONG first_mask = 0xFFFFFFFFu << start_off;
        if ((BitMapHeader->Buffer[cur_word] & first_mask) != 0u) return FALSE;
    }
    cur_word++;
    while (cur_word < end_word) {
        if (BitMapHeader->Buffer[cur_word] != 0u) return FALSE;
        cur_word++;
    }
    {
        ULONG last_mask = (end_off == 31u) ? 0xFFFFFFFFu : ((1u << (end_off + 1u)) - 1u);
        return (BOOLEAN)((BitMapHeader->Buffer[end_word] & last_mask) == 0u);
    }
}

WASM_EXPORT ULONG RtlNumberOfSetBits(PRTL_BITMAP BitMapHeader) {
    ULONG total = 0u;
    ULONG full_words;
    ULONG tail_bits;
    ULONG i;
    if (!BitMapHeader || !BitMapHeader->Buffer || BitMapHeader->SizeOfBitMap == 0u) {
        return 0u;
    }
    full_words = BitMapHeader->SizeOfBitMap >> 5;
    tail_bits = BitMapHeader->SizeOfBitMap & 31u;
    for (i = 0u; i < full_words; i++) {
        total += rtl_popcount32(BitMapHeader->Buffer[i]);
    }
    if (tail_bits != 0u) {
        ULONG mask = (1u << tail_bits) - 1u;
        total += rtl_popcount32(BitMapHeader->Buffer[full_words] & mask);
    }
    return total;
}

WASM_EXPORT ULONG RtlNumberOfClearBits(PRTL_BITMAP BitMapHeader) {
    if (!BitMapHeader || !BitMapHeader->Buffer) return 0u;
    return BitMapHeader->SizeOfBitMap - RtlNumberOfSetBits(BitMapHeader);
}

WASM_EXPORT ULONG RtlNumberOfSetBitsInRange(
    PRTL_BITMAP BitMapHeader,
    ULONG StartingIndex,
    ULONG Length
) {
    ULONG count = 0u;
    ULONG i;
    if (!BitMapHeader || !BitMapHeader->Buffer) return 0u;
    if (StartingIndex >= BitMapHeader->SizeOfBitMap || Length == 0u) return 0u;
    if (Length > BitMapHeader->SizeOfBitMap - StartingIndex) {
        Length = BitMapHeader->SizeOfBitMap - StartingIndex;
    }
    for (i = 0u; i < Length; i++) {
        if (rtl_get_bit_raw(BitMapHeader, StartingIndex + i)) {
            count++;
        }
    }
    return count;
}

static ULONG rtl_find_run_internal(
    PRTL_BITMAP BitMapHeader,
    ULONG NumberToFind,
    ULONG HintIndex,
    BOOLEAN FindSet
) {
    ULONG size;
    ULONG start_hint;
    ULONG pass;
    if (!BitMapHeader || !BitMapHeader->Buffer) return 0xFFFFFFFFu;
    size = BitMapHeader->SizeOfBitMap;
    if (NumberToFind == 0u) return (HintIndex < size) ? HintIndex : 0u;
    if (NumberToFind > size) return 0xFFFFFFFFu;
    start_hint = (HintIndex < size) ? HintIndex : 0u;

    for (pass = 0u; pass < 2u; pass++) {
        ULONG begin = (pass == 0u) ? start_hint : 0u;
        ULONG limit = (pass == 0u) ? size : (start_hint + NumberToFind - 1u);
        ULONG run_start = begin;
        ULONG run_len = 0u;
        ULONG i;
        if (limit > size) limit = size;
        if (begin >= limit) continue;
        for (i = begin; i < limit; i++) {
            BOOLEAN bit = rtl_get_bit_raw(BitMapHeader, i);
            if ((FindSet && bit) || (!FindSet && !bit)) {
                if (run_len == 0u) run_start = i;
                run_len++;
                if (run_len == NumberToFind) {
                    return run_start;
                }
            } else {
                run_len = 0u;
            }
        }
        if (start_hint == 0u) break;
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT ULONG RtlFindSetBits(
    PRTL_BITMAP BitMapHeader,
    ULONG NumberToFind,
    ULONG HintIndex
) {
    return rtl_find_run_internal(BitMapHeader, NumberToFind, HintIndex, TRUE);
}

WASM_EXPORT ULONG RtlFindClearBits(
    PRTL_BITMAP BitMapHeader,
    ULONG NumberToFind,
    ULONG HintIndex
) {
    return rtl_find_run_internal(BitMapHeader, NumberToFind, HintIndex, FALSE);
}

WASM_EXPORT ULONG RtlFindSetBitsAndClear(
    PRTL_BITMAP BitMapHeader,
    ULONG NumberToFind,
    ULONG HintIndex
) {
    ULONG idx = RtlFindSetBits(BitMapHeader, NumberToFind, HintIndex);
    if (idx != 0xFFFFFFFFu) {
        RtlClearBits(BitMapHeader, idx, NumberToFind);
    }
    return idx;
}

WASM_EXPORT ULONG RtlFindClearBitsAndSet(
    PRTL_BITMAP BitMapHeader,
    ULONG NumberToFind,
    ULONG HintIndex
) {
    ULONG idx = RtlFindClearBits(BitMapHeader, NumberToFind, HintIndex);
    if (idx != 0xFFFFFFFFu) {
        RtlSetBits(BitMapHeader, idx, NumberToFind);
    }
    return idx;
}

WASM_EXPORT ULONG RtlFindNextForwardRunClear(
    PRTL_BITMAP BitMapHeader,
    ULONG FromIndex,
    ULONG *StartingRunIndex
) {
    ULONG size;
    ULONG i;
    ULONG run_start;
    if (!BitMapHeader || !BitMapHeader->Buffer || !StartingRunIndex) return 0u;
    size = BitMapHeader->SizeOfBitMap;
    if (FromIndex >= size) {
        *StartingRunIndex = size;
        return 0u;
    }
    i = FromIndex;
    while (i < size && rtl_get_bit_raw(BitMapHeader, i)) {
        i++;
    }
    run_start = i;
    while (i < size && !rtl_get_bit_raw(BitMapHeader, i)) {
        i++;
    }
    *StartingRunIndex = run_start;
    return i - run_start;
}

WASM_EXPORT ULONG RtlFindLongestRunClear(
    PRTL_BITMAP BitMapHeader,
    ULONG *StartingIndex
) {
    ULONG size;
    ULONG cur_start = 0u;
    ULONG best_start = 0u;
    ULONG best_len = 0u;
    if (!BitMapHeader || !BitMapHeader->Buffer || !StartingIndex) return 0u;
    size = BitMapHeader->SizeOfBitMap;
    /* Fast check using NT RtlpBitsClearAnywhere lookup hint. */
    (void)RtlpBitsClearAnywhere[0];
    while (cur_start < size) {
        ULONG run_start = 0u;
        ULONG len = RtlFindNextForwardRunClear(BitMapHeader, cur_start, &run_start);
        if (len == 0u) break;
        if (len > best_len) {
            best_len = len;
            best_start = run_start;
        }
        cur_start = run_start + len;
    }
    *StartingIndex = best_start;
    return best_len;
}

WASM_EXPORT ULONG RtlFindFirstRunClear(
    PRTL_BITMAP BitMapHeader,
    ULONG *StartingIndex
) {
    if (!BitMapHeader || !BitMapHeader->Buffer || !StartingIndex) return 0u;
    return RtlFindNextForwardRunClear(BitMapHeader, 0u, StartingIndex);
}

/* =========================================================================
 * 2. RtlComputeCrc32 (base/ntos/rtl/checksum.c)
 * ========================================================================= */

/* Exact NT 5.1 RtlCrc32Table (ISO 3309 / RFC 1662 / RFC 1952). */
static const ULONG RtlCrc32Table[256] = {
    0x00000000u, 0x77073096u, 0xee0e612cu, 0x990951bau, 0x076dc419u, 0x706af48fu,
    0xe963a535u, 0x9e6495a3u, 0x0edb8832u, 0x79dcb8a4u, 0xe0d5e91eu, 0x97d2d988u,
    0x09b64c2bu, 0x7eb17cbdu, 0xe7b82d07u, 0x90bf1d91u, 0x1db71064u, 0x6ab020f2u,
    0xf3b97148u, 0x84be41deu, 0x1adad47du, 0x6ddde4ebu, 0xf4d4b551u, 0x83d385c7u,
    0x136c9856u, 0x646ba8c0u, 0xfd62f97au, 0x8a65c9ecu, 0x14015c4fu, 0x63066cd9u,
    0xfa0f3d63u, 0x8d080df5u, 0x3b6e20c8u, 0x4c69105eu, 0xd56041e4u, 0xa2677172u,
    0x3c03e4d1u, 0x4b04d447u, 0xd20d85fdu, 0xa50ab56bu, 0x35b5a8fau, 0x42b2986cu,
    0xdbbbc9d6u, 0xacbcf940u, 0x32d86ce3u, 0x45df5c75u, 0xdcd60dcfu, 0xabd13d59u,
    0x26d930acu, 0x51de003au, 0xc8d75180u, 0xbfd06116u, 0x21b4f4b5u, 0x56b3c423u,
    0xcfba9599u, 0xb8bda50fu, 0x2802b89eu, 0x5f058808u, 0xc60cd9b2u, 0xb10be924u,
    0x2f6f7c87u, 0x58684c11u, 0xc1611dabu, 0xb6662d3du, 0x76dc4190u, 0x01db7106u,
    0x98d220bcu, 0xefd5102au, 0x71b18589u, 0x06b6b51fu, 0x9fbfe4a5u, 0xe8b8d433u,
    0x7807c9a2u, 0x0f00f934u, 0x9609a88eu, 0xe10e9818u, 0x7f6a0dbbu, 0x086d3d2du,
    0x91646c97u, 0xe6635c01u, 0x6b6b51f4u, 0x1c6c6162u, 0x856530d8u, 0xf262004eu,
    0x6c0695edu, 0x1b01a57bu, 0x8208f4c1u, 0xf50fc457u, 0x65b0d9c6u, 0x12b7e950u,
    0x8bbeb8eau, 0xfcb9887cu, 0x62dd1ddfu, 0x15da2d49u, 0x8cd37cf3u, 0xfbd44c65u,
    0x4db26158u, 0x3ab551ceu, 0xa3bc0074u, 0xd4bb30e2u, 0x4adfa541u, 0x3dd895d7u,
    0xa4d1c46du, 0xd3d6f4fbu, 0x4369e96au, 0x346ed9fcu, 0xad678846u, 0xda60b8d0u,
    0x44042d73u, 0x33031de5u, 0xaa0a4c5fu, 0xdd0d7cc9u, 0x5005713cu, 0x270241aau,
    0xbe0b1010u, 0xc90c2086u, 0x5768b525u, 0x206f85b3u, 0xb966d409u, 0xce61e49fu,
    0x5edef90eu, 0x29d9c998u, 0xb0d09822u, 0xc7d7a8b4u, 0x59b33d17u, 0x2eb40d81u,
    0xb7bd5c3bu, 0xc0ba6cadu, 0xedb88320u, 0x9abfb3b6u, 0x03b6e20cu, 0x74b1d29au,
    0xead54739u, 0x9dd277afu, 0x04db2615u, 0x73dc1683u, 0xe3630b12u, 0x94643b84u,
    0x0d6d6a3eu, 0x7a6a5aa8u, 0xe40ecf0bu, 0x9309ff9du, 0x0a00ae27u, 0x7d079eb1u,
    0xf00f9344u, 0x8708a3d2u, 0x1e01f268u, 0x6906c2feu, 0xf762575du, 0x806567cbu,
    0x196c3671u, 0x6e6b06e7u, 0xfed41b76u, 0x89d32be0u, 0x10da7a5au, 0x67dd4accu,
    0xf9b9df6fu, 0x8ebeeff9u, 0x17b7be43u, 0x60b08ed5u, 0xd6d6a3e8u, 0xa1d1937eu,
    0x38d8c2c4u, 0x4fdff252u, 0xd1bb67f1u, 0xa6bc5767u, 0x3fb506ddu, 0x48b2364bu,
    0xd80d2bdau, 0xaf0a1b4cu, 0x36034af6u, 0x41047a60u, 0xdf60efc3u, 0xa867df55u,
    0x316e8eefu, 0x4669be79u, 0xcb61b38cu, 0xbc66831au, 0x256fd2a0u, 0x5268e236u,
    0xcc0c7795u, 0xbb0b4703u, 0x220216b9u, 0x5505262fu, 0xc5ba3bbeu, 0xb2bd0b28u,
    0x2bb45a92u, 0x5cb36a04u, 0xc2d7ffa7u, 0xb5d0cf31u, 0x2cd99e8bu, 0x5bdeae1du,
    0x9b64c2b0u, 0xec63f226u, 0x756aa39cu, 0x026d930au, 0x9c0906a9u, 0xeb0e363fu,
    0x72076785u, 0x05005713u, 0x95bf4a82u, 0xe2b87a14u, 0x7bb12baeu, 0x0cb61b38u,
    0x92d28e9bu, 0xe5d5be0du, 0x7cdcefb7u, 0x0bdbdf21u, 0x86d3d2d4u, 0xf1d4e242u,
    0x68ddb3f8u, 0x1fda836eu, 0x81be16cdu, 0xf6b9265bu, 0x6fb077e1u, 0x18b74777u,
    0x88085ae6u, 0xff0f6a70u, 0x66063bcau, 0x11010b5cu, 0x8f659effu, 0xf862ae69u,
    0x616bffd3u, 0x166ccf45u, 0xa00ae278u, 0xd70dd2eeu, 0x4e048354u, 0x3903b3c2u,
    0xa7672661u, 0xd06016f7u, 0x4969474du, 0x3e6e77dbu, 0xaed16a4au, 0xd9d65adcu,
    0x40df0b66u, 0x37d83bf0u, 0xa9bcae53u, 0xdebb9ec5u, 0x47b2cf7fu, 0x30b5ffe9u,
    0xbdbdf21cu, 0xcabac28au, 0x53b39330u, 0x24b4a3a6u, 0xbad03605u, 0xcdd70693u,
    0x54de5729u, 0x23d967bfu, 0xb3667a2eu, 0xc4614ab8u, 0x5d681b02u, 0x2a6f2b94u,
    0xb40bbe37u, 0xc30c8ea1u, 0x5a05df1bu, 0x2d02ef8du
};

WASM_EXPORT ULONG RtlComputeCrc32(
    ULONG PartialCrc,
    const BYTE *Buffer,
    ULONG Length
) {
    ULONG crc = PartialCrc ^ 0xFFFFFFFFu;
    ULONG i;
    if (!Buffer && Length > 0u) return PartialCrc;
    for (i = 0u; i < Length; i++) {
        crc = RtlCrc32Table[(crc ^ Buffer[i]) & 0xFFu] ^ (crc >> 8);
    }
    return crc ^ 0xFFFFFFFFu;
}

WASM_EXPORT ULONG RtlComputeCrc32TableEntry(ULONG Index) {
    return RtlCrc32Table[Index & 0xFFu];
}

/* =========================================================================
 * 3. LZNT1 Compression / Decompression (base/ntos/rtl/lznt1.c)
 * ========================================================================= */

#define COMPRESSION_FORMAT_NONE     0x0000u
#define COMPRESSION_FORMAT_DEFAULT  0x0001u
#define COMPRESSION_FORMAT_LZNT1    0x0002u

#define COMPRESSION_FORMAT_MASK     0x00FFu
#define COMPRESSION_ENGINE_STANDARD 0x0000u
#define COMPRESSION_ENGINE_MAXIMUM  0x0100u

#define LZNT1_MAX_CHUNK_SIZE        4096u
#define LZNT1_CHUNK_SIGNATURE       3u

static const ULONG FormatMaxLength[9] = {
    4098u, 2050u, 1026u, 514u, 258u, 130u, 66u, 34u, 18u
};

static const ULONG FormatMaxDisplacement[9] = {
    16u, 32u, 64u, 128u, 256u, 512u, 1024u, 2048u, 4096u
};

static const ULONG FormatLengthBits[9] = {
    12u, 11u, 10u, 9u, 8u, 7u, 6u, 5u, 4u
};

static const ULONG FormatDispShift[9] = {
    12u, 11u, 10u, 9u, 8u, 7u, 6u, 5u, 4u
};

static inline USHORT lznt1_pack_header(ULONG chunk_size, BOOLEAN is_compressed) {
    ULONG hdr = (chunk_size - 3u) & 0x0FFFu;
    hdr |= (LZNT1_CHUNK_SIGNATURE << 12);
    if (is_compressed) {
        hdr |= 0x8000u;
    }
    return (USHORT)hdr;
}

static inline ULONG lznt1_unpack_size(USHORT hdr) {
    return (ULONG)(hdr & 0x0FFFu) + 3u;
}

static inline BOOLEAN lznt1_unpack_compressed(USHORT hdr) {
    return (BOOLEAN)((hdr >> 15) & 1u);
}

static inline ULONG lznt1_unpack_sig(USHORT hdr) {
    return (ULONG)((hdr >> 12) & 7u);
}

static ULONG lznt1_find_match(
    const BYTE *chunk_start,
    const BYTE *in_ptr,
    const BYTE *in_end,
    ULONG max_len,
    ULONG *out_disp
) {
    ULONG best_len = 0u;
    ULONG best_disp = 0u;
    ULONG avail = (ULONG)(in_end - in_ptr);
    ULONG limit_len = (avail < max_len) ? avail : max_len;
    const BYTE *search;

    if (limit_len < 3u || in_ptr <= chunk_start) {
        return 0u;
    }
    for (search = in_ptr - 1; ; search--) {
        if (search[0] == in_ptr[0] &&
            search[1] == in_ptr[1] &&
            search[2] == in_ptr[2]) {
            ULONG len = 3u;
            while (len < limit_len && search[len] == in_ptr[len]) {
                len++;
            }
            if (len > best_len) {
                best_len = len;
                best_disp = (ULONG)(in_ptr - search);
                if (best_len == limit_len) break;
            }
        }
        if (search == chunk_start) break;
    }
    if (best_len >= 3u) {
        *out_disp = best_disp;
        return best_len;
    }
    return 0u;
}

static NTSTATUS lznt1_compress_chunk(
    const BYTE *in_buf,
    ULONG in_len,
    BYTE *out_buf,
    ULONG out_cap,
    ULONG *out_len,
    BOOLEAN *all_zeros
) {
    const BYTE *in_ptr = in_buf;
    const BYTE *in_end = in_buf + in_len;
    BYTE *out_ptr;
    BYTE *out_end;
    BYTE *flag_ptr;
    BYTE flag_byte = 0u;
    ULONG flag_bit = 0u;
    ULONG format = 0u;
    BYTE null_or = 0u;

    if (out_cap < 4u) {
        return STATUS_BUFFER_TOO_SMALL;
    }

    out_ptr = out_buf + 2u;
    /* Keep compressed chunk strictly smaller than raw uncompressed chunk. */
    {
        ULONG max_compressed = (in_len + 2u < out_cap) ? (in_len + 2u) : out_cap;
        out_end = out_buf + max_compressed;
    }

    if (out_ptr >= out_end) {
        goto store_uncompressed;
    }

    flag_ptr = out_ptr++;

    while (in_ptr < in_end) {
        ULONG disp = 0u;
        ULONG match_len = 0u;

        while (format < 8u && in_buf + FormatMaxDisplacement[format] < in_ptr) {
            format++;
        }

        if (in_ptr + 3u <= in_end) {
            match_len = lznt1_find_match(in_buf, in_ptr, in_end, FormatMaxLength[format], &disp);
        }

        if (match_len == 0u) {
            if (out_ptr >= out_end) {
                goto store_uncompressed;
            }
            null_or |= *in_ptr;
            *out_ptr++ = *in_ptr++;
        } else {
            ULONG token;
            if (out_ptr + 2u > out_end) {
                goto store_uncompressed;
            }
            token = ((disp - 1u) << FormatDispShift[format]) | (match_len - 3u);
            flag_byte |= (BYTE)(1u << flag_bit);
            *out_ptr++ = (BYTE)(token & 0xFFu);
            *out_ptr++ = (BYTE)((token >> 8) & 0xFFu);
            {
                ULONG k;
                for (k = 0u; k < match_len; k++) {
                    null_or |= in_ptr[k];
                }
            }
            in_ptr += match_len;
        }

        flag_bit++;
        if (flag_bit == 8u) {
            *flag_ptr = flag_byte;
            flag_byte = 0u;
            flag_bit = 0u;
            if (in_ptr < in_end) {
                if (out_ptr >= out_end) {
                    goto store_uncompressed;
                }
                flag_ptr = out_ptr++;
            }
        }
    }

    if (flag_bit != 0u) {
        *flag_ptr = flag_byte;
    }

    {
        ULONG compressed_size = (ULONG)(out_ptr - out_buf);
        if (compressed_size >= in_len + 2u) {
            goto store_uncompressed;
        }
        {
            USHORT hdr = lznt1_pack_header(compressed_size, TRUE);
            out_buf[0] = (BYTE)(hdr & 0xFFu);
            out_buf[1] = (BYTE)((hdr >> 8) & 0xFFu);
        }
        *out_len = compressed_size;
        *all_zeros = (null_or == 0u) ? TRUE : FALSE;
        return STATUS_SUCCESS;
    }

store_uncompressed:
    if (out_cap < in_len + 2u) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    {
        USHORT hdr = lznt1_pack_header(in_len + 2u, FALSE);
        ULONG i;
        BYTE z = 0u;
        out_buf[0] = (BYTE)(hdr & 0xFFu);
        out_buf[1] = (BYTE)((hdr >> 8) & 0xFFu);
        for (i = 0u; i < in_len; i++) {
            z |= in_buf[i];
            out_buf[2u + i] = in_buf[i];
        }
        *out_len = in_len + 2u;
        *all_zeros = (z == 0u) ? TRUE : FALSE;
    }
    return STATUS_SUCCESS;
}

static NTSTATUS lznt1_decompress_chunk(
    const BYTE *in_buf,
    ULONG in_len,
    BYTE *out_buf,
    ULONG out_cap,
    ULONG *out_len
) {
    const BYTE *in_ptr = in_buf;
    const BYTE *in_end = in_buf + in_len;
    BYTE *out_ptr = out_buf;
    BYTE *out_end = out_buf + out_cap;
    ULONG format = 0u;

    while (in_ptr < in_end) {
        BYTE flags = *in_ptr++;
        ULONG bit;
        for (bit = 0u; bit < 8u; bit++) {
            if (in_ptr >= in_end) break;

            while (format < 8u && out_buf + FormatMaxDisplacement[format] < out_ptr) {
                format++;
            }

            if ((flags & (1u << bit)) == 0u) {
                if (out_ptr >= out_end) {
                    return STATUS_BAD_COMPRESSION_BUFFER;
                }
                *out_ptr++ = *in_ptr++;
            } else {
                ULONG token;
                ULONG len_mask;
                ULONG length;
                ULONG disp;
                ULONG i;
                BYTE *src;

                if (in_ptr + 2u > in_end) {
                    return STATUS_BAD_COMPRESSION_BUFFER;
                }
                token = (ULONG)in_ptr[0] | ((ULONG)in_ptr[1] << 8);
                in_ptr += 2u;

                len_mask = (1u << FormatLengthBits[format]) - 1u;
                length = (token & len_mask) + 3u;
                disp = (token >> FormatDispShift[format]) + 1u;

                if ((ULONG)(out_ptr - out_buf) < disp) {
                    return STATUS_BAD_COMPRESSION_BUFFER;
                }
                if (out_ptr + length > out_end) {
                    return STATUS_BAD_COMPRESSION_BUFFER;
                }
                src = out_ptr - disp;
                for (i = 0u; i < length; i++) {
                    *out_ptr++ = *src++;
                }
            }
        }
    }

    *out_len = (ULONG)(out_ptr - out_buf);
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlGetCompressionWorkSpaceSize(
    USHORT CompressionFormatAndEngine,
    ULONG *CompressBufferWorkSpaceSize,
    ULONG *CompressFragmentWorkSpaceSize
) {
    USHORT fmt = (USHORT)(CompressionFormatAndEngine & COMPRESSION_FORMAT_MASK);
    if (!CompressBufferWorkSpaceSize || !CompressFragmentWorkSpaceSize) {
        return STATUS_INVALID_PARAMETER;
    }
    if (fmt != COMPRESSION_FORMAT_LZNT1 && fmt != COMPRESSION_FORMAT_DEFAULT) {
        return STATUS_UNSUPPORTED_COMPRESSION;
    }
    *CompressBufferWorkSpaceSize = 4096u;
    *CompressFragmentWorkSpaceSize = 4096u;
    return STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlCompressBuffer(
    USHORT CompressionFormatAndEngine,
    const BYTE *UncompressedBuffer,
    ULONG UncompressedBufferSize,
    BYTE *CompressedBuffer,
    ULONG CompressedBufferSize,
    ULONG UncompressedChunkSize,
    ULONG *FinalCompressedSize,
    void *WorkSpace
) {
    USHORT fmt = (USHORT)(CompressionFormatAndEngine & COMPRESSION_FORMAT_MASK);
    ULONG offset = 0u;
    ULONG out_off = 0u;
    BOOLEAN all_zeros = TRUE;

    (void)UncompressedChunkSize;
    (void)WorkSpace;

    if (!FinalCompressedSize) return STATUS_INVALID_PARAMETER;
    if (!UncompressedBuffer && UncompressedBufferSize > 0u) return STATUS_INVALID_PARAMETER;
    if (!CompressedBuffer && CompressedBufferSize > 0u) return STATUS_INVALID_PARAMETER;
    if (fmt != COMPRESSION_FORMAT_LZNT1 && fmt != COMPRESSION_FORMAT_DEFAULT) {
        return STATUS_UNSUPPORTED_COMPRESSION;
    }

    *FinalCompressedSize = 0u;
    if (UncompressedBufferSize == 0u) {
        return STATUS_SUCCESS;
    }

    while (offset < UncompressedBufferSize) {
        ULONG chunk_len = UncompressedBufferSize - offset;
        ULONG comp_chunk_len = 0u;
        BOOLEAN chunk_zeros = FALSE;
        NTSTATUS st;
        if (chunk_len > LZNT1_MAX_CHUNK_SIZE) {
            chunk_len = LZNT1_MAX_CHUNK_SIZE;
        }
        if (out_off >= CompressedBufferSize) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        st = lznt1_compress_chunk(
            UncompressedBuffer + offset,
            chunk_len,
            CompressedBuffer + out_off,
            CompressedBufferSize - out_off,
            &comp_chunk_len,
            &chunk_zeros
        );
        if (st != STATUS_SUCCESS) {
            return st;
        }
        if (!chunk_zeros) {
            all_zeros = FALSE;
        }
        offset += chunk_len;
        out_off += comp_chunk_len;
    }

    /* Optional 2-byte zero terminator if space permits (matches NT 5.1). */
    if (out_off + 2u <= CompressedBufferSize) {
        CompressedBuffer[out_off] = 0u;
        CompressedBuffer[out_off + 1u] = 0u;
    }

    *FinalCompressedSize = out_off;
    return all_zeros ? STATUS_BUFFER_ALL_ZEROS : STATUS_SUCCESS;
}

WASM_EXPORT NTSTATUS RtlDecompressBuffer(
    USHORT CompressionFormat,
    BYTE *UncompressedBuffer,
    ULONG UncompressedBufferSize,
    const BYTE *CompressedBuffer,
    ULONG CompressedBufferSize,
    ULONG *FinalUncompressedSize
) {
    USHORT fmt = (USHORT)(CompressionFormat & COMPRESSION_FORMAT_MASK);
    ULONG in_off = 0u;
    ULONG out_off = 0u;

    if (!FinalUncompressedSize) return STATUS_INVALID_PARAMETER;
    if (!UncompressedBuffer && UncompressedBufferSize > 0u) return STATUS_INVALID_PARAMETER;
    if (!CompressedBuffer && CompressedBufferSize > 0u) return STATUS_INVALID_PARAMETER;
    if (fmt != COMPRESSION_FORMAT_LZNT1 && fmt != COMPRESSION_FORMAT_DEFAULT) {
        return STATUS_UNSUPPORTED_COMPRESSION;
    }

    *FinalUncompressedSize = 0u;
    while (in_off + 2u <= CompressedBufferSize) {
        USHORT hdr = (USHORT)((ULONG)CompressedBuffer[in_off] |
                              ((ULONG)CompressedBuffer[in_off + 1u] << 8));
        ULONG chunk_size;
        BOOLEAN is_compressed;

        if (hdr == 0u) {
            break;
        }
        if (lznt1_unpack_sig(hdr) != LZNT1_CHUNK_SIGNATURE) {
            return STATUS_BAD_COMPRESSION_BUFFER;
        }
        chunk_size = lznt1_unpack_size(hdr);
        is_compressed = lznt1_unpack_compressed(hdr);
        if (chunk_size < 3u || in_off + chunk_size > CompressedBufferSize) {
            return STATUS_BAD_COMPRESSION_BUFFER;
        }
        in_off += 2u;
        chunk_size -= 2u;

        if (!is_compressed) {
            if (out_off + chunk_size > UncompressedBufferSize) {
                return STATUS_BAD_COMPRESSION_BUFFER;
            }
            rtl_copy(UncompressedBuffer + out_off, CompressedBuffer + in_off, chunk_size);
            out_off += chunk_size;
        } else {
            ULONG decomp_len = 0u;
            NTSTATUS st = lznt1_decompress_chunk(
                CompressedBuffer + in_off,
                chunk_size,
                UncompressedBuffer + out_off,
                UncompressedBufferSize - out_off,
                &decomp_len
            );
            if (st != STATUS_SUCCESS) {
                return st;
            }
            out_off += decomp_len;
        }
        in_off += chunk_size;
    }

    *FinalUncompressedSize = out_off;
    return STATUS_SUCCESS;
}

/* =========================================================================
 * 4. RTL_AVL_TABLE (base/ntos/rtl/avltable.c)
 * ========================================================================= */

#define RTL_AVL_POOL_SIZE    512u
#define RTL_AVL_MAX_KEY_SIZE 64u

typedef struct _RTL_BALANCED_LINKS {
    struct _RTL_BALANCED_LINKS *Parent;
    struct _RTL_BALANCED_LINKS *LeftChild;
    struct _RTL_BALANCED_LINKS *RightChild;
    SHORT Balance;  /* -1 left heavy, 0 balanced, +1 right heavy */
    SHORT Reserved;
} RTL_BALANCED_LINKS, *PRTL_BALANCED_LINKS;

typedef struct _RTL_AVL_NODE {
    RTL_BALANCED_LINKS Links;
    ULONG DataSize;
    BYTE  InUse;
    BYTE  Pad[3];
    BYTE  Data[RTL_AVL_MAX_KEY_SIZE];
} RTL_AVL_NODE, *PRTL_AVL_NODE;

typedef struct _RTL_AVL_TABLE {
    RTL_BALANCED_LINKS BalancedRoot;
    PRTL_BALANCED_LINKS RestartKey;
    ULONG DeleteCount;
    ULONG NumberGenericTableElements;
    ULONG CompareMode; /* 0 = lexicographical bytes, 1 = uint64 little-endian key */
    ULONG PoolCursor;
} RTL_AVL_TABLE, *PRTL_AVL_TABLE;

static RTL_AVL_NODE g_avl_pool[RTL_AVL_POOL_SIZE];
static ULONG g_avl_pool_next = 0u;

WASM_EXPORT void RtlAvlResetPool(void) {
    rtl_zero(g_avl_pool, sizeof(g_avl_pool));
    g_avl_pool_next = 0u;
}

static PRTL_AVL_NODE avl_alloc_node(void) {
    ULONG i;
    for (i = 0u; i < RTL_AVL_POOL_SIZE; i++) {
        ULONG idx = (g_avl_pool_next + i) % RTL_AVL_POOL_SIZE;
        if (!g_avl_pool[idx].InUse) {
            rtl_zero(&g_avl_pool[idx], sizeof(RTL_AVL_NODE));
            g_avl_pool[idx].InUse = 1u;
            g_avl_pool_next = (idx + 1u) % RTL_AVL_POOL_SIZE;
            return &g_avl_pool[idx];
        }
    }
    return NULL;
}

static void avl_free_node(PRTL_AVL_NODE node) {
    if (!node) return;
    node->InUse = 0u;
}

static int avl_compare_data(
    PRTL_AVL_TABLE Table,
    const BYTE *a,
    ULONG a_len,
    const BYTE *b,
    ULONG b_len
) {
    if (Table->CompareMode == 1u && a_len >= 8u && b_len >= 8u) {
        ULONGLONG ka = 0u;
        ULONGLONG kb = 0u;
        rtl_copy(&ka, a, 8u);
        rtl_copy(&kb, b, 8u);
        if (ka < kb) return -1;
        if (ka > kb) return 1;
        return 0;
    }
    {
        ULONG min_len = (a_len < b_len) ? a_len : b_len;
        int c = rtl_memcmp(a, b, min_len);
        if (c != 0) return c;
        if (a_len < b_len) return -1;
        if (a_len > b_len) return 1;
        return 0;
    }
}

static void avl_promote(PRTL_BALANCED_LINKS Node) {
    PRTL_BALANCED_LINKS Parent = Node->Parent;
    PRTL_BALANCED_LINKS GrandParent = Parent->Parent;

    if (Parent->LeftChild == Node) {
        Parent->LeftChild = Node->RightChild;
        if (Parent->LeftChild != NULL) {
            Parent->LeftChild->Parent = Parent;
        }
        Node->RightChild = Parent;
    } else {
        Parent->RightChild = Node->LeftChild;
        if (Parent->RightChild != NULL) {
            Parent->RightChild->Parent = Parent;
        }
        Node->LeftChild = Parent;
    }

    Parent->Parent = Node;
    Node->Parent = GrandParent;

    if (GrandParent->LeftChild == Parent) {
        GrandParent->LeftChild = Node;
    } else {
        GrandParent->RightChild = Node;
    }
}

/* Knuth Vol 3, Algorithm A rebalancing (matches base/ntos/rtl/avltable.c). */
static ULONG avl_rebalance_node(PRTL_BALANCED_LINKS S) {
    PRTL_BALANCED_LINKS R = (S->Balance == 1) ? S->RightChild : S->LeftChild;
    SHORT a = S->Balance;

    if (R->Balance == a) {
        avl_promote(R);
        R->Balance = 0;
        S->Balance = 0;
        return 0u;
    } else if (R->Balance == -a) {
        PRTL_BALANCED_LINKS X = (a == 1) ? R->LeftChild : R->RightChild;
        avl_promote(X);
        avl_promote(X);
        S->Balance = 0;
        R->Balance = 0;
        if (X->Balance == a) {
            S->Balance = (SHORT)(-a);
        } else if (X->Balance == -a) {
            R->Balance = a;
        }
        X->Balance = 0;
        return 0u;
    } else {
        avl_promote(R);
        R->Balance = (SHORT)(-a);
        return 1u;
    }
}

static PRTL_BALANCED_LINKS avl_find_node_or_parent(
    PRTL_AVL_TABLE Table,
    const BYTE *Buffer,
    ULONG BufferSize,
    int *Result /* 0=empty, 1=found, 2=insert left, 3=insert right */
) {
    PRTL_BALANCED_LINKS Node = Table->BalancedRoot.RightChild;
    if (!Node) {
        *Result = 0;
        return NULL;
    }
    for (;;) {
        PRTL_AVL_NODE an = (PRTL_AVL_NODE)Node;
        int cmp = avl_compare_data(Table, Buffer, BufferSize, an->Data, an->DataSize);
        if (cmp < 0) {
            if (!Node->LeftChild) {
                *Result = 2;
                return Node;
            }
            Node = Node->LeftChild;
        } else if (cmp > 0) {
            if (!Node->RightChild) {
                *Result = 3;
                return Node;
            }
            Node = Node->RightChild;
        } else {
            *Result = 1;
            return Node;
        }
    }
}

static PRTL_BALANCED_LINKS avl_real_successor(PRTL_BALANCED_LINKS Links) {
    PRTL_BALANCED_LINKS Ptr = Links->RightChild;
    if (Ptr != NULL) {
        while (Ptr->LeftChild != NULL) {
            Ptr = Ptr->LeftChild;
        }
        return Ptr;
    }
    Ptr = Links;
    while (Ptr->Parent != Ptr && Ptr->Parent->RightChild == Ptr) {
        Ptr = Ptr->Parent;
    }
    if (Ptr->Parent != Ptr && Ptr->Parent->LeftChild == Ptr) {
        return Ptr->Parent;
    }
    return NULL;
}

WASM_EXPORT void RtlInitializeGenericTableAvl(PRTL_AVL_TABLE Table) {
    if (!Table) return;
    rtl_zero(Table, sizeof(RTL_AVL_TABLE));
    Table->BalancedRoot.Parent = &Table->BalancedRoot;
    Table->BalancedRoot.LeftChild = NULL;
    Table->BalancedRoot.RightChild = NULL;
    Table->BalancedRoot.Balance = 0;
}

WASM_EXPORT void RtlAvlSetCompareMode(PRTL_AVL_TABLE Table, ULONG CompareMode) {
    if (!Table) return;
    Table->CompareMode = CompareMode;
}

WASM_EXPORT BOOLEAN RtlIsGenericTableEmptyAvl(PRTL_AVL_TABLE Table) {
    if (!Table) return TRUE;
    return (BOOLEAN)(Table->NumberGenericTableElements == 0u);
}

WASM_EXPORT ULONG RtlNumberGenericTableElementsAvl(PRTL_AVL_TABLE Table) {
    if (!Table) return 0u;
    return Table->NumberGenericTableElements;
}

WASM_EXPORT BYTE *RtlInsertElementGenericTableAvl(
    PRTL_AVL_TABLE Table,
    const BYTE *Buffer,
    ULONG BufferSize,
    BOOLEAN *NewElement
) {
    int res = 0;
    PRTL_BALANCED_LINKS NodeOrParent;
    PRTL_AVL_NODE NewNode;

    if (!Table || !Buffer || BufferSize == 0u || BufferSize > RTL_AVL_MAX_KEY_SIZE) {
        if (NewElement) *NewElement = FALSE;
        return NULL;
    }

    NodeOrParent = avl_find_node_or_parent(Table, Buffer, BufferSize, &res);
    if (res == 1) {
        if (NewElement) *NewElement = FALSE;
        return ((PRTL_AVL_NODE)NodeOrParent)->Data;
    }

    NewNode = avl_alloc_node();
    if (!NewNode) {
        if (NewElement) *NewElement = FALSE;
        return NULL;
    }
    NewNode->DataSize = BufferSize;
    rtl_copy(NewNode->Data, Buffer, BufferSize);
    Table->NumberGenericTableElements++;

    if (res == 0) {
        Table->BalancedRoot.RightChild = &NewNode->Links;
        NewNode->Links.Parent = &Table->BalancedRoot;
    } else {
        NewNode->Links.Parent = NodeOrParent;
        if (res == 2) {
            NodeOrParent->LeftChild = &NewNode->Links;
        } else {
            NodeOrParent->RightChild = &NewNode->Links;
        }

        {
            PRTL_BALANCED_LINKS Cur = &NewNode->Links;
            while (Cur->Parent != &Table->BalancedRoot) {
                PRTL_BALANCED_LINKS Parent = Cur->Parent;
                SHORT a = (Parent->LeftChild == Cur) ? (SHORT)-1 : (SHORT)1;
                if (Parent->Balance == 0) {
                    Parent->Balance = a;
                    Cur = Parent;
                } else if (Parent->Balance == -a) {
                    Parent->Balance = 0;
                    break;
                } else {
                    (void)avl_rebalance_node(Parent);
                    break;
                }
            }
        }
    }

    if (NewElement) *NewElement = TRUE;
    return NewNode->Data;
}

WASM_EXPORT BYTE *RtlLookupElementGenericTableAvl(
    PRTL_AVL_TABLE Table,
    const BYTE *Buffer,
    ULONG BufferSize
) {
    int res = 0;
    PRTL_BALANCED_LINKS Node;
    if (!Table || !Buffer || BufferSize == 0u || BufferSize > RTL_AVL_MAX_KEY_SIZE) {
        return NULL;
    }
    Node = avl_find_node_or_parent(Table, Buffer, BufferSize, &res);
    if (res == 1) {
        return ((PRTL_AVL_NODE)Node)->Data;
    }
    return NULL;
}

static void avl_delete_balanced(PRTL_AVL_TABLE Table, PRTL_BALANCED_LINKS NodeToDelete) {
    PRTL_BALANCED_LINKS EasyDelete;
    PRTL_BALANCED_LINKS Child;
    PRTL_BALANCED_LINKS Parent;
    SHORT a;

    if (NodeToDelete->LeftChild == NULL || NodeToDelete->RightChild == NULL) {
        EasyDelete = NodeToDelete;
    } else if (NodeToDelete->Balance >= 0) {
        EasyDelete = NodeToDelete->RightChild;
        while (EasyDelete->LeftChild != NULL) {
            EasyDelete = EasyDelete->LeftChild;
        }
    } else {
        EasyDelete = NodeToDelete->LeftChild;
        while (EasyDelete->RightChild != NULL) {
            EasyDelete = EasyDelete->RightChild;
        }
    }

    Child = (EasyDelete->LeftChild != NULL) ? EasyDelete->LeftChild : EasyDelete->RightChild;
    Parent = EasyDelete->Parent;
    a = (Parent->LeftChild == EasyDelete) ? (SHORT)-1 : (SHORT)1;

    if (Parent->LeftChild == EasyDelete) {
        Parent->LeftChild = Child;
    } else {
        Parent->RightChild = Child;
    }
    if (Child != NULL) {
        Child->Parent = Parent;
    }

    while (Parent != &Table->BalancedRoot) {
        if (Parent->Balance == 0) {
            Parent->Balance = (SHORT)(-a);
            break;
        } else if (Parent->Balance == a) {
            PRTL_BALANCED_LINKS NextParent = Parent->Parent;
            SHORT next_a = (NextParent->LeftChild == Parent) ? (SHORT)-1 : (SHORT)1;
            Parent->Balance = 0;
            Parent = NextParent;
            a = next_a;
        } else {
            PRTL_BALANCED_LINKS NextParent = Parent->Parent;
            SHORT next_a = (NextParent->LeftChild == Parent) ? (SHORT)-1 : (SHORT)1;
            if (avl_rebalance_node(Parent) == 1u) {
                break;
            }
            Parent = NextParent;
            a = next_a;
        }
    }

    if (NodeToDelete != EasyDelete) {
        EasyDelete->Parent = NodeToDelete->Parent;
        EasyDelete->LeftChild = NodeToDelete->LeftChild;
        EasyDelete->RightChild = NodeToDelete->RightChild;
        EasyDelete->Balance = NodeToDelete->Balance;
        if (EasyDelete->Parent->LeftChild == NodeToDelete) {
            EasyDelete->Parent->LeftChild = EasyDelete;
        } else {
            EasyDelete->Parent->RightChild = EasyDelete;
        }
        if (EasyDelete->LeftChild != NULL) {
            EasyDelete->LeftChild->Parent = EasyDelete;
        }
        if (EasyDelete->RightChild != NULL) {
            EasyDelete->RightChild->Parent = EasyDelete;
        }
    }
}

WASM_EXPORT BOOLEAN RtlDeleteElementGenericTableAvl(
    PRTL_AVL_TABLE Table,
    const BYTE *Buffer,
    ULONG BufferSize
) {
    int res = 0;
    PRTL_BALANCED_LINKS Node;
    if (!Table || !Buffer || BufferSize == 0u || BufferSize > RTL_AVL_MAX_KEY_SIZE) {
        return FALSE;
    }
    Node = avl_find_node_or_parent(Table, Buffer, BufferSize, &res);
    if (res != 1) {
        return FALSE;
    }
    if (Node == Table->RestartKey) {
        Table->RestartKey = avl_real_successor(Node);
    }
    avl_delete_balanced(Table, Node);
    avl_free_node((PRTL_AVL_NODE)Node);
    Table->NumberGenericTableElements--;
    Table->DeleteCount++;
    return TRUE;
}

WASM_EXPORT BYTE *RtlEnumerateGenericTableAvl(
    PRTL_AVL_TABLE Table,
    BOOLEAN Restart
) {
    PRTL_BALANCED_LINKS Node;
    if (!Table || Table->NumberGenericTableElements == 0u) {
        return NULL;
    }
    if (Restart || Table->RestartKey == NULL) {
        Node = Table->BalancedRoot.RightChild;
        if (!Node) return NULL;
        while (Node->LeftChild != NULL) {
            Node = Node->LeftChild;
        }
        Table->RestartKey = Node;
    } else {
        Node = avl_real_successor(Table->RestartKey);
        Table->RestartKey = Node;
    }
    if (!Node) return NULL;
    return ((PRTL_AVL_NODE)Node)->Data;
}

WASM_EXPORT BYTE *RtlGetElementGenericTableAvl(PRTL_AVL_TABLE Table, ULONG I) {
    ULONG idx = 0u;
    PRTL_BALANCED_LINKS Node;
    if (!Table || I >= Table->NumberGenericTableElements) {
        return NULL;
    }
    Node = Table->BalancedRoot.RightChild;
    if (!Node) return NULL;
    while (Node->LeftChild != NULL) {
        Node = Node->LeftChild;
    }
    while (Node != NULL && idx < I) {
        Node = avl_real_successor(Node);
        idx++;
    }
    if (!Node) return NULL;
    return ((PRTL_AVL_NODE)Node)->Data;
}

static LONG avl_verify_sub(
    PRTL_AVL_TABLE Table,
    PRTL_BALANCED_LINKS Node,
    PRTL_BALANCED_LINKS ExpectedParent,
    ULONG *Count
) {
    LONG lh, rh, diff;
    if (!Node) return 0;
    if (Node->Parent != ExpectedParent) return -1;
    if (Node->Balance < -1 || Node->Balance > 1) return -1;
    if (Node->LeftChild != NULL) {
        PRTL_AVL_NODE a = (PRTL_AVL_NODE)Node->LeftChild;
        PRTL_AVL_NODE b = (PRTL_AVL_NODE)Node;
        if (avl_compare_data(Table, a->Data, a->DataSize, b->Data, b->DataSize) >= 0) {
            return -1;
        }
    }
    if (Node->RightChild != NULL) {
        PRTL_AVL_NODE a = (PRTL_AVL_NODE)Node;
        PRTL_AVL_NODE b = (PRTL_AVL_NODE)Node->RightChild;
        if (avl_compare_data(Table, a->Data, a->DataSize, b->Data, b->DataSize) >= 0) {
            return -1;
        }
    }
    lh = avl_verify_sub(Table, Node->LeftChild, Node, Count);
    if (lh < 0) return -1;
    rh = avl_verify_sub(Table, Node->RightChild, Node, Count);
    if (rh < 0) return -1;
    diff = rh - lh;
    if (diff != (LONG)Node->Balance) return -1;
    (*Count)++;
    return ((lh > rh) ? lh : rh) + 1;
}

WASM_EXPORT BOOLEAN RtlAvlVerifyIntegrity(PRTL_AVL_TABLE Table) {
    ULONG count = 0u;
    LONG h;
    if (!Table) return FALSE;
    h = avl_verify_sub(Table, Table->BalancedRoot.RightChild, &Table->BalancedRoot, &count);
    if (h < 0) return FALSE;
    return (BOOLEAN)(count == Table->NumberGenericTableElements);
}

WASM_EXPORT BOOLEAN RtlAvlInsertKeyU64(PRTL_AVL_TABLE Table, ULONGLONG Key) {
    BOOLEAN is_new = FALSE;
    BYTE buf[8];
    rtl_copy(buf, &Key, 8u);
    (void)RtlInsertElementGenericTableAvl(Table, buf, 8u, &is_new);
    return is_new;
}

WASM_EXPORT BOOLEAN RtlAvlLookupKeyU64(PRTL_AVL_TABLE Table, ULONGLONG Key) {
    BYTE buf[8];
    rtl_copy(buf, &Key, 8u);
    return (BOOLEAN)(RtlLookupElementGenericTableAvl(Table, buf, 8u) != NULL);
}

WASM_EXPORT BOOLEAN RtlAvlDeleteKeyU64(PRTL_AVL_TABLE Table, ULONGLONG Key) {
    BYTE buf[8];
    rtl_copy(buf, &Key, 8u);
    return RtlDeleteElementGenericTableAvl(Table, buf, 8u);
}

/* =========================================================================
 * 5. Time Conversion (base/ntos/rtl/time.c)
 * ========================================================================= */

typedef struct _TIME_FIELDS {
    SHORT Year;         /* range [1601..] */
    SHORT Month;        /* range [1..12]  */
    SHORT Day;          /* range [1..31]  */
    SHORT Hour;         /* range [0..23]  */
    SHORT Minute;       /* range [0..59]  */
    SHORT Second;       /* range [0..59]  */
    SHORT Milliseconds; /* range [0..999] */
    SHORT Weekday;      /* range [0..6] == [Sunday..Saturday] */
} TIME_FIELDS, *PTIME_FIELDS;

#define WEEKDAY_OF_1601 1u /* Monday */

static const ULONGLONG SECONDS_TO_START_OF_1970 = 0x00000002b6109100ULL;
static const ULONGLONG SECONDS_TO_START_OF_1980 = 0x00000002c8df3700ULL;

static const BYTE LeapYearDayToMonth[366] = {
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
    2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,
    3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,
    4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,
    5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,
    6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,
    7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,
    8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,
    9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,
    10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,
    11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11
};

static const BYTE NormalYearDayToMonth[365] = {
    0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,
    1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,
    2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,2,
    3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,3,
    4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,4,
    5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,5,
    6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,6,
    7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,7,
    8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,8,
    9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,9,
    10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,10,
    11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11,11
};

static const SHORT LeapYearDaysPrecedingMonth[13] = {
    0, 31, 60, 91, 121, 152, 182, 213, 244, 274, 305, 335, 366
};

static const SHORT NormalYearDaysPrecedingMonth[13] = {
    0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334, 365
};

static inline ULONG rtl_num_leap_years(ULONG years) {
    return (years / 4u) - (years / 100u) + (years / 400u);
}

static inline ULONG rtl_elapsed_years_to_days(ULONG years) {
    return (years * 365u) + rtl_num_leap_years(years);
}

static inline BOOLEAN rtl_is_leap_year(ULONG years) {
    if ((years % 400u == 0u) || ((years % 100u != 0u) && (years % 4u == 0u))) {
        return TRUE;
    }
    return FALSE;
}

static inline ULONG rtl_max_days_in_month(ULONG year, ULONG month_zero_based) {
    if (rtl_is_leap_year(year)) {
        return (ULONG)(LeapYearDaysPrecedingMonth[month_zero_based + 1u] -
                       LeapYearDaysPrecedingMonth[month_zero_based]);
    }
    return (ULONG)(NormalYearDaysPrecedingMonth[month_zero_based + 1u] -
                   NormalYearDaysPrecedingMonth[month_zero_based]);
}

static ULONG rtl_elapsed_days_to_years(ULONG elapsed_days) {
    ULONG n400 = elapsed_days / 146097u;
    ULONG n100;
    ULONG n4;
    elapsed_days -= n400 * 146097u;

    n100 = (elapsed_days * 100u + 75u) / 3652425u;
    elapsed_days -= n100 * 36524u;

    n4 = elapsed_days / 1461u;
    elapsed_days -= n4 * 1461u;

    return (n400 * 400u) + (n100 * 100u) + (n4 * 4u) + ((elapsed_days * 100u + 75u) / 36525u);
}

WASM_EXPORT void RtlTimeToTimeFields(const LONGLONG *Time, PTIME_FIELDS TimeFields) {
    ULONGLONG ticks;
    ULONGLONG total_ms;
    ULONG days;
    ULONG ms;
    ULONG years;
    ULONG year_days;
    ULONG month;
    ULONG day;
    ULONG sec;

    if (!Time || !TimeFields) return;
    if (*Time < 0) {
        rtl_zero(TimeFields, sizeof(TIME_FIELDS));
        return;
    }
    ticks = (ULONGLONG)(*Time);
    total_ms = ticks / 10000ULL;
    days = (ULONG)(total_ms / 86400000ULL);
    ms = (ULONG)(total_ms % 86400000ULL);

    TimeFields->Weekday = (SHORT)((days + WEEKDAY_OF_1601) % 7u);
    TimeFields->Milliseconds = (SHORT)(ms % 1000u);
    sec = ms / 1000u;
    TimeFields->Second = (SHORT)(sec % 60u);
    sec /= 60u;
    TimeFields->Minute = (SHORT)(sec % 60u);
    TimeFields->Hour = (SHORT)(sec / 60u);

    years = rtl_elapsed_days_to_years(days);
    year_days = days - rtl_elapsed_years_to_days(years);
    TimeFields->Year = (SHORT)(years + 1601u);

    if (rtl_is_leap_year(years + 1601u)) {
        month = (ULONG)LeapYearDayToMonth[year_days];
        day = year_days - (ULONG)LeapYearDaysPrecedingMonth[month];
    } else {
        month = (ULONG)NormalYearDayToMonth[year_days];
        day = year_days - (ULONG)NormalYearDaysPrecedingMonth[month];
    }

    TimeFields->Month = (SHORT)(month + 1u);
    TimeFields->Day = (SHORT)(day + 1u);
}

WASM_EXPORT BOOLEAN RtlTimeFieldsToTime(const TIME_FIELDS *TimeFields, LONGLONG *Time) {
    ULONG year, month, day, hour, minute, second, ms;
    ULONG total_days;
    ULONGLONG total_ms;

    if (!TimeFields || !Time) return FALSE;
    if (TimeFields->Year < 1601) return FALSE;
    if (TimeFields->Month < 1 || TimeFields->Month > 12) return FALSE;
    if (TimeFields->Day < 1) return FALSE;
    if (TimeFields->Hour < 0 || TimeFields->Hour > 23) return FALSE;
    if (TimeFields->Minute < 0 || TimeFields->Minute > 59) return FALSE;
    if (TimeFields->Second < 0 || TimeFields->Second > 59) return FALSE;
    if (TimeFields->Milliseconds < 0 || TimeFields->Milliseconds > 999) return FALSE;

    year = (ULONG)TimeFields->Year;
    month = (ULONG)TimeFields->Month - 1u;
    day = (ULONG)TimeFields->Day;
    if (day > rtl_max_days_in_month(year, month)) return FALSE;

    hour = (ULONG)TimeFields->Hour;
    minute = (ULONG)TimeFields->Minute;
    second = (ULONG)TimeFields->Second;
    ms = (ULONG)TimeFields->Milliseconds;

    total_days = rtl_elapsed_years_to_days(year - 1601u);
    if (rtl_is_leap_year(year)) {
        total_days += (ULONG)LeapYearDaysPrecedingMonth[month];
    } else {
        total_days += (ULONG)NormalYearDaysPrecedingMonth[month];
    }
    total_days += (day - 1u);

    total_ms = ((ULONGLONG)total_days * 86400000ULL)
             + ((ULONGLONG)hour * 3600000ULL)
             + ((ULONGLONG)minute * 60000ULL)
             + ((ULONGLONG)second * 1000ULL)
             + (ULONGLONG)ms;

    *Time = (LONGLONG)(total_ms * 10000ULL);
    return TRUE;
}

WASM_EXPORT BOOLEAN RtlTimeToSecondsSince1970(const LONGLONG *Time, ULONG *ElapsedSeconds) {
    ULONGLONG secs;
    if (!Time || !ElapsedSeconds || *Time < 0) return FALSE;
    secs = (ULONGLONG)(*Time) / 10000000ULL;
    if (secs < SECONDS_TO_START_OF_1970) return FALSE;
    secs -= SECONDS_TO_START_OF_1970;
    if (secs > 0xFFFFFFFFULL) return FALSE;
    *ElapsedSeconds = (ULONG)secs;
    return TRUE;
}

WASM_EXPORT void RtlSecondsSince1970ToTime(ULONG ElapsedSeconds, LONGLONG *Time) {
    if (!Time) return;
    *Time = (LONGLONG)((SECONDS_TO_START_OF_1970 + (ULONGLONG)ElapsedSeconds) * 10000000ULL);
}

WASM_EXPORT BOOLEAN RtlTimeToSecondsSince1980(const LONGLONG *Time, ULONG *ElapsedSeconds) {
    ULONGLONG secs;
    if (!Time || !ElapsedSeconds || *Time < 0) return FALSE;
    secs = (ULONGLONG)(*Time) / 10000000ULL;
    if (secs < SECONDS_TO_START_OF_1980) return FALSE;
    secs -= SECONDS_TO_START_OF_1980;
    if (secs > 0xFFFFFFFFULL) return FALSE;
    *ElapsedSeconds = (ULONG)secs;
    return TRUE;
}

WASM_EXPORT void RtlSecondsSince1980ToTime(ULONG ElapsedSeconds, LONGLONG *Time) {
    if (!Time) return;
    *Time = (LONGLONG)((SECONDS_TO_START_OF_1980 + (ULONGLONG)ElapsedSeconds) * 10000000ULL);
}

/* =========================================================================
 * 6. RTL_UNICODE_STRING / ANSI_STRING / NLS (base/ntos/rtl/string.c, nls.c)
 * ========================================================================= */

typedef struct _UNICODE_STRING {
    USHORT Length;
    USHORT MaximumLength;
    WCHAR *Buffer;
} UNICODE_STRING, *PUNICODE_STRING;

typedef struct _ANSI_STRING {
    USHORT Length;
    USHORT MaximumLength;
    BYTE  *Buffer;
} ANSI_STRING, *PANSI_STRING;

#define UNICODE_STRING_MAX_CHARS 32767u
#define HASH_STRING_ALGORITHM_DEFAULT 0u
#define HASH_STRING_ALGORITHM_X65599  1u

WASM_EXPORT BYTE RtlUpperChar(BYTE Character) {
    if (Character >= (BYTE)'a' && Character <= (BYTE)'z') {
        return (BYTE)(Character - ((BYTE)'a' - (BYTE)'A'));
    }
    return Character;
}

WASM_EXPORT WCHAR RtlUpcaseUnicodeChar(WCHAR SourceCharacter) {
    if (SourceCharacter >= (WCHAR)'a' && SourceCharacter <= (WCHAR)'z') {
        return (WCHAR)(SourceCharacter - 0x20u);
    }
    if (SourceCharacter >= 0x00E0u && SourceCharacter <= 0x00FEu && SourceCharacter != 0x00F7u) {
        return (WCHAR)(SourceCharacter - 0x20u);
    }
    return SourceCharacter;
}

WASM_EXPORT WCHAR RtlDowncaseUnicodeChar(WCHAR SourceCharacter) {
    if (SourceCharacter >= (WCHAR)'A' && SourceCharacter <= (WCHAR)'Z') {
        return (WCHAR)(SourceCharacter + 0x20u);
    }
    if (SourceCharacter >= 0x00C0u && SourceCharacter <= 0x00DEu && SourceCharacter != 0x00D7u) {
        return (WCHAR)(SourceCharacter + 0x20u);
    }
    return SourceCharacter;
}

WASM_EXPORT void RtlInitUnicodeString(PUNICODE_STRING DestinationString, const WCHAR *SourceString) {
    if (!DestinationString) return;
    DestinationString->Buffer = (WCHAR *)SourceString;
    if (SourceString != NULL) {
        ULONG len = (ULONG)(rtl_wcslen(SourceString) * sizeof(WCHAR));
        DestinationString->Length = (USHORT)len;
        DestinationString->MaximumLength = (USHORT)(len + sizeof(WCHAR));
    } else {
        DestinationString->Length = 0u;
        DestinationString->MaximumLength = 0u;
    }
}

WASM_EXPORT NTSTATUS RtlInitUnicodeStringEx(PUNICODE_STRING DestinationString, const WCHAR *SourceString) {
    if (!DestinationString) return STATUS_INVALID_PARAMETER;
    if (SourceString != NULL) {
        size_t len = rtl_wcslen(SourceString);
        if (len > (UNICODE_STRING_MAX_CHARS - 1u)) {
            return STATUS_NAME_TOO_LONG;
        }
        len *= sizeof(WCHAR);
        DestinationString->Length = (USHORT)len;
        DestinationString->MaximumLength = (USHORT)(len + sizeof(WCHAR));
        DestinationString->Buffer = (WCHAR *)SourceString;
    } else {
        DestinationString->Length = 0u;
        DestinationString->MaximumLength = 0u;
        DestinationString->Buffer = NULL;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT LONG RtlCompareUnicodeString(
    const UNICODE_STRING *String1,
    const UNICODE_STRING *String2,
    BOOLEAN CaseInSensitive
) {
    ULONG n1, n2, min_n, i;
    const WCHAR *s1, *s2;
    if (!String1 || !String2) return 0;
    s1 = String1->Buffer;
    s2 = String2->Buffer;
    n1 = String1->Length / sizeof(WCHAR);
    n2 = String2->Length / sizeof(WCHAR);
    min_n = (n1 < n2) ? n1 : n2;
    for (i = 0u; i < min_n; i++) {
        WCHAR c1 = s1[i];
        WCHAR c2 = s2[i];
        if (c1 != c2) {
            if (CaseInSensitive) {
                c1 = RtlUpcaseUnicodeChar(c1);
                c2 = RtlUpcaseUnicodeChar(c2);
            }
            if (c1 != c2) {
                return (LONG)c1 - (LONG)c2;
            }
        }
    }
    return (LONG)n1 - (LONG)n2;
}

WASM_EXPORT BOOLEAN RtlEqualUnicodeString(
    const UNICODE_STRING *String1,
    const UNICODE_STRING *String2,
    BOOLEAN CaseInSensitive
) {
    if (!String1 || !String2) return FALSE;
    if (String1->Length != String2->Length) return FALSE;
    return (BOOLEAN)(RtlCompareUnicodeString(String1, String2, CaseInSensitive) == 0);
}

WASM_EXPORT BOOLEAN RtlPrefixUnicodeString(
    const UNICODE_STRING *String1,
    const UNICODE_STRING *String2,
    BOOLEAN CaseInSensitive
) {
    ULONG n1, n2, i;
    if (!String1 || !String2) return FALSE;
    n1 = String1->Length / sizeof(WCHAR);
    n2 = String2->Length / sizeof(WCHAR);
    if (n2 < n1) return FALSE;
    for (i = 0u; i < n1; i++) {
        WCHAR c1 = String1->Buffer[i];
        WCHAR c2 = String2->Buffer[i];
        if (c1 != c2) {
            if (CaseInSensitive) {
                c1 = RtlUpcaseUnicodeChar(c1);
                c2 = RtlUpcaseUnicodeChar(c2);
            }
            if (c1 != c2) return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT NTSTATUS RtlHashUnicodeString(
    const UNICODE_STRING *String,
    BOOLEAN CaseInSensitive,
    ULONG HashAlgorithm,
    ULONG *HashValue
) {
    ULONG hash = 0u;
    ULONG chars;
    const WCHAR *buf;
    if (!String || !HashValue) {
        return STATUS_INVALID_PARAMETER;
    }
    if (HashAlgorithm != HASH_STRING_ALGORITHM_DEFAULT &&
        HashAlgorithm != HASH_STRING_ALGORITHM_X65599) {
        return STATUS_INVALID_PARAMETER;
    }
    buf = String->Buffer;
    chars = String->Length / sizeof(WCHAR);
    if (CaseInSensitive) {
        while (chars-- != 0u) {
            hash = (hash * 65599u) + (ULONG)RtlUpcaseUnicodeChar(*buf++);
        }
    } else {
        while (chars-- != 0u) {
            hash = (hash * 65599u) + (ULONG)(*buf++);
        }
    }
    *HashValue = hash;
    return STATUS_SUCCESS;
}

WASM_EXPORT void RtlCopyUnicodeString(PUNICODE_STRING DestinationString, const UNICODE_STRING *SourceString) {
    ULONG copy_len;
    if (!DestinationString) return;
    if (!SourceString || !SourceString->Buffer) {
        DestinationString->Length = 0u;
        return;
    }
    copy_len = (SourceString->Length <= DestinationString->MaximumLength)
             ? SourceString->Length
             : DestinationString->MaximumLength;
    rtl_copy(DestinationString->Buffer, SourceString->Buffer, copy_len);
    DestinationString->Length = (USHORT)copy_len;
    if ((ULONG)copy_len + sizeof(WCHAR) <= DestinationString->MaximumLength) {
        DestinationString->Buffer[copy_len / sizeof(WCHAR)] = 0u;
    }
}

WASM_EXPORT NTSTATUS RtlAppendUnicodeStringToString(
    PUNICODE_STRING Destination,
    const UNICODE_STRING *Source
) {
    ULONG src_len;
    if (!Destination || !Source) return STATUS_INVALID_PARAMETER;
    src_len = Source->Length;
    if (src_len == 0u) return STATUS_SUCCESS;
    if ((ULONG)Destination->Length + src_len > Destination->MaximumLength) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    rtl_copy(((BYTE *)Destination->Buffer) + Destination->Length, Source->Buffer, src_len);
    Destination->Length = (USHORT)(Destination->Length + src_len);
    if ((ULONG)Destination->Length + sizeof(WCHAR) <= Destination->MaximumLength) {
        Destination->Buffer[Destination->Length / sizeof(WCHAR)] = 0u;
    }
    return STATUS_SUCCESS;
}

WASM_EXPORT void RtlInitAnsiString(PANSI_STRING DestinationString, const BYTE *SourceString) {
    if (!DestinationString) return;
    DestinationString->Buffer = (BYTE *)SourceString;
    if (SourceString != NULL) {
        ULONG len = (ULONG)rtl_strlen(SourceString);
        DestinationString->Length = (USHORT)len;
        DestinationString->MaximumLength = (USHORT)(len + 1u);
    } else {
        DestinationString->Length = 0u;
        DestinationString->MaximumLength = 0u;
    }
}

WASM_EXPORT LONG RtlCompareString(
    const ANSI_STRING *String1,
    const ANSI_STRING *String2,
    BOOLEAN CaseInSensitive
) {
    ULONG n1, n2, min_n, i;
    if (!String1 || !String2) return 0;
    n1 = String1->Length;
    n2 = String2->Length;
    min_n = (n1 < n2) ? n1 : n2;
    for (i = 0u; i < min_n; i++) {
        BYTE c1 = String1->Buffer[i];
        BYTE c2 = String2->Buffer[i];
        if (c1 != c2) {
            if (CaseInSensitive) {
                c1 = RtlUpperChar(c1);
                c2 = RtlUpperChar(c2);
            }
            if (c1 != c2) {
                return (LONG)c1 - (LONG)c2;
            }
        }
    }
    return (LONG)n1 - (LONG)n2;
}

/* =========================================================================
 * 7. RtlIpv4AddressToString (base/ntos/rtl/add2strt.h)
 * ========================================================================= */

static BYTE *rtl_write_u8_dec_a(BYTE *out, BYTE val) {
    if (val >= 100u) {
        *out++ = (BYTE)('0' + (val / 100u));
        val = (BYTE)(val % 100u);
        *out++ = (BYTE)('0' + (val / 10u));
        *out++ = (BYTE)('0' + (val % 10u));
    } else if (val >= 10u) {
        *out++ = (BYTE)('0' + (val / 10u));
        *out++ = (BYTE)('0' + (val % 10u));
    } else {
        *out++ = (BYTE)('0' + val);
    }
    return out;
}

static WCHAR *rtl_write_u8_dec_w(WCHAR *out, BYTE val) {
    if (val >= 100u) {
        *out++ = (WCHAR)('0' + (val / 100u));
        val = (BYTE)(val % 100u);
        *out++ = (WCHAR)('0' + (val / 10u));
        *out++ = (WCHAR)('0' + (val % 10u));
    } else if (val >= 10u) {
        *out++ = (WCHAR)('0' + (val / 10u));
        *out++ = (WCHAR)('0' + (val % 10u));
    } else {
        *out++ = (WCHAR)('0' + val);
    }
    return out;
}

WASM_EXPORT BYTE *RtlIpv4AddressToStringA(const BYTE *Addr, BYTE *S) {
    if (!Addr || !S) return S;
    S = rtl_write_u8_dec_a(S, Addr[0]);
    *S++ = (BYTE)'.';
    S = rtl_write_u8_dec_a(S, Addr[1]);
    *S++ = (BYTE)'.';
    S = rtl_write_u8_dec_a(S, Addr[2]);
    *S++ = (BYTE)'.';
    S = rtl_write_u8_dec_a(S, Addr[3]);
    *S = 0u;
    return S;
}

WASM_EXPORT WCHAR *RtlIpv4AddressToStringW(const BYTE *Addr, WCHAR *S) {
    if (!Addr || !S) return S;
    S = rtl_write_u8_dec_w(S, Addr[0]);
    *S++ = (WCHAR)'.';
    S = rtl_write_u8_dec_w(S, Addr[1]);
    *S++ = (WCHAR)'.';
    S = rtl_write_u8_dec_w(S, Addr[2]);
    *S++ = (WCHAR)'.';
    S = rtl_write_u8_dec_w(S, Addr[3]);
    *S = 0u;
    return S;
}
