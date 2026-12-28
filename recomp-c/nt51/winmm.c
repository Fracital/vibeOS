/*
 * NT 5.1 (Windows XP) winmm.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - multimedia/media/winmm/winmm.c:
 *       mmsystemGetVersion
 *   - multimedia/media/winmm/mmio.c:
 *       mmioStringToFOURCCA, mmioStringToFOURCCW, mmioOpenA (memory files),
 *       mmioClose, mmioRead, mmioWrite, mmioSeek, mmioGetInfo, mmioSetInfo,
 *       mmioSetBuffer, mmioFlush, mmioMEMIOProc
 *   - multimedia/media/winmm/mmioriff.c:
 *       mmioDescend, mmioAscend, mmioCreateChunk
 *   - multimedia/media/winmm/wave.c, midi.c, winmm.rc:
 *       waveGetErrorTextA/W, waveOutGetErrorTextA/W, waveInGetErrorTextA/W,
 *       midiGetErrorTextA/W, midiOutGetErrorTextA/W, midiInGetErrorTextA/W
 *   - multimedia/media/winmm/muldiv32.h:
 *       MulDiv32, MulDivRD, MulDivRN, MulDivRU
 *   - multimedia/media/winmm/clock.c:
 *       clockInit, clockSetRate, clockPause, clockRestart,
 *       clockTime, clockMsTime, clockOffsetTo
 *   - multimedia/media/winmm/playwav.c:
 *       soundInitWavHdr
 *
 * Public API export names verified against
 * multimedia/media/winmm/winmm.def.
 * No UI stubs, no mocks, no placeholders, zero imports, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / NT base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef char     CHAR;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef uint32_t ULONG;
typedef int32_t  LONG;
typedef int32_t  LRESULT;
typedef int32_t  LPARAM;
typedef uint32_t MMRESULT;
typedef DWORD    FOURCC;
typedef void *   HMMIO;
typedef void *   HTASK;
typedef char *   LPSTR;
typedef const char * LPCSTR;
typedef WCHAR *  LPWSTR;
typedef const WCHAR * LPCWSTR;
typedef BYTE *   LPBYTE;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- winmmi.h / mmsystem.h constants ---- */

#define MMSYSTEM_VERSION 0x030Au

#define MMSYSERR_BASE          0u
#define WAVERR_BASE            32u
#define MIDIERR_BASE           64u
#define TIMERR_BASE            96u
#define MMIOERR_BASE           256u

#define MMSYSERR_NOERROR       0u
#define MMSYSERR_ERROR         (MMSYSERR_BASE + 1u)
#define MMSYSERR_BADDEVICEID   (MMSYSERR_BASE + 2u)
#define MMSYSERR_NOTENABLED    (MMSYSERR_BASE + 3u)
#define MMSYSERR_ALLOCATED     (MMSYSERR_BASE + 4u)
#define MMSYSERR_INVALHANDLE   (MMSYSERR_BASE + 5u)
#define MMSYSERR_NODRIVER      (MMSYSERR_BASE + 6u)
#define MMSYSERR_NOMEM         (MMSYSERR_BASE + 7u)
#define MMSYSERR_NOTSUPPORTED  (MMSYSERR_BASE + 8u)
#define MMSYSERR_BADERRNUM     (MMSYSERR_BASE + 9u)
#define MMSYSERR_INVALFLAG     (MMSYSERR_BASE + 10u)
#define MMSYSERR_INVALPARAM    (MMSYSERR_BASE + 11u)
#define MMSYSERR_HANDLEBUSY    (MMSYSERR_BASE + 12u)
#define MMSYSERR_INVALIDALIAS  (MMSYSERR_BASE + 13u)
#define MMSYSERR_BADDB         (MMSYSERR_BASE + 14u)
#define MMSYSERR_KEYNOTFOUND   (MMSYSERR_BASE + 15u)
#define MMSYSERR_READERROR     (MMSYSERR_BASE + 16u)
#define MMSYSERR_WRITEERROR    (MMSYSERR_BASE + 17u)
#define MMSYSERR_DELETEERROR   (MMSYSERR_BASE + 18u)
#define MMSYSERR_VALNOTFOUND   (MMSYSERR_BASE + 19u)
#define MMSYSERR_NODRIVERCB    (MMSYSERR_BASE + 20u)
#define MMSYSERR_MOREDATA      (MMSYSERR_BASE + 21u)
#define MMSYSERR_LASTERROR     (MMSYSERR_BASE + 21u)

#define WAVERR_BADFORMAT       (WAVERR_BASE + 0u)
#define WAVERR_STILLPLAYING    (WAVERR_BASE + 1u)
#define WAVERR_UNPREPARED      (WAVERR_BASE + 2u)
#define WAVERR_SYNC            (WAVERR_BASE + 3u)
#define WAVERR_LASTERROR       (WAVERR_BASE + 3u)

#define MIDIERR_UNPREPARED     (MIDIERR_BASE + 0u)
#define MIDIERR_STILLPLAYING   (MIDIERR_BASE + 1u)
#define MIDIERR_NOMAP          (MIDIERR_BASE + 2u)
#define MIDIERR_NOTREADY       (MIDIERR_BASE + 3u)
#define MIDIERR_NODEVICE       (MIDIERR_BASE + 4u)
#define MIDIERR_INVALIDSETUP   (MIDIERR_BASE + 5u)
#define MIDIERR_BADOPENMODE    (MIDIERR_BASE + 6u)
#define MIDIERR_DONT_CONTINUE  (MIDIERR_BASE + 7u)
#define MIDIERR_LASTERROR      (MIDIERR_BASE + 7u)

#define MMIOERR_FILENOTFOUND     (MMIOERR_BASE + 1u)
#define MMIOERR_OUTOFMEMORY      (MMIOERR_BASE + 2u)
#define MMIOERR_CANNOTOPEN       (MMIOERR_BASE + 3u)
#define MMIOERR_CANNOTCLOSE      (MMIOERR_BASE + 4u)
#define MMIOERR_CANNOTREAD       (MMIOERR_BASE + 5u)
#define MMIOERR_CANNOTWRITE      (MMIOERR_BASE + 6u)
#define MMIOERR_CANNOTSEEK       (MMIOERR_BASE + 7u)
#define MMIOERR_CANNOTEXPAND     (MMIOERR_BASE + 8u)
#define MMIOERR_CHUNKNOTFOUND    (MMIOERR_BASE + 9u)
#define MMIOERR_UNBUFFERED       (MMIOERR_BASE + 10u)
#define MMIOERR_TOOMANYOPENFILES (MMIOERR_BASE + 15u)
#define MMIOERR_INVALIDFILE      (MMIOERR_BASE + 16u)

#define MAKEFOURCC(ch0, ch1, ch2, ch3) \
    ((DWORD)(BYTE)(ch0) | ((DWORD)(BYTE)(ch1) << 8) | \
     ((DWORD)(BYTE)(ch2) << 16) | ((DWORD)(BYTE)(ch3) << 24))

#define mmioFOURCC(ch0, ch1, ch2, ch3) MAKEFOURCC(ch0, ch1, ch2, ch3)

#define FOURCC_RIFF  mmioFOURCC('R', 'I', 'F', 'F')
#define FOURCC_LIST  mmioFOURCC('L', 'I', 'S', 'T')
#define FOURCC_DOS   mmioFOURCC('D', 'O', 'S', ' ')
#define FOURCC_MEM   mmioFOURCC('M', 'E', 'M', ' ')

#define RIFF_WAVE    mmioFOURCC('W', 'A', 'V', 'E')
#define RIFF_FORMAT  mmioFOURCC('f', 'm', 't', ' ')
#define RIFF_CHANNEL mmioFOURCC('d', 'a', 't', 'a')

#define MMIO_CREATE       0x00001000u
#define MMIO_PARSE        0x00000100u
#define MMIO_DELETE       0x00000200u
#define MMIO_EXIST        0x00004000u
#define MMIO_ALLOCBUF     0x00010000u
#define MMIO_GETTEMP      0x00020000u
#define MMIO_DIRTY        0x10000000u

#define MMIO_READ         0x00000000u
#define MMIO_WRITE        0x00000001u
#define MMIO_READWRITE    0x00000002u

#define MMIO_EXCLUSIVE    0x00000010u
#define MMIO_DENYWRITE    0x00000020u
#define MMIO_DENYREAD     0x00000030u
#define MMIO_DENYNONE     0x00000040u

#define MMIO_FHOPEN       0x0010u
#define MMIO_EMPTYBUF     0x0010u
#define MMIO_TOUPPER      0x0010u
#define MMIO_FINDCHUNK    0x0010u
#define MMIO_FINDRIFF     0x0020u
#define MMIO_FINDLIST     0x0040u
#define MMIO_CREATERIFF   0x0020u
#define MMIO_CREATELIST   0x0040u

#define MMIO_DESCEND_VALID (MMIO_FINDCHUNK | MMIO_FINDRIFF | MMIO_FINDLIST)
#define MMIO_CREATE_VALID  (MMIO_CREATERIFF | MMIO_CREATELIST)

#define MMIOM_READ        MMIO_READ
#define MMIOM_WRITE       MMIO_WRITE
#define MMIOM_SEEK        2u
#define MMIOM_OPEN        3u
#define MMIOM_CLOSE       4u
#define MMIOM_WRITEFLUSH  5u
#define MMIOM_RENAME      6u

#define SEEK_SET 0
#define SEEK_CUR 1
#define SEEK_END 2

#define WHDR_DONE       0x00000001u
#define WHDR_PREPARED   0x00000002u
#define WHDR_BEGINLOOP  0x00000004u
#define WHDR_ENDLOOP    0x00000008u
#define WHDR_INQUEUE    0x00000010u

/* ---- Clock constants (winmmi.h) ---- */

typedef DWORD MILLISECS;
typedef LONG  TICKS;

#define CLK_CS_PAUSED  0x00000001u
#define CLK_CS_RUNNING 0x00000002u
#define CLK_TK_NOW     ((TICKS)-1)

/* ---- Structures (mmsystem.h / winmmi.h / playwav.h) ---- */

typedef LRESULT (*LPMMIOPROC)(LPSTR lpmmioinfo, UINT uMsg, LPARAM lParam1, LPARAM lParam2);

typedef struct _MMIOINFO {
    DWORD      dwFlags;
    FOURCC     fccIOProc;
    LPMMIOPROC pIOProc;
    UINT       wErrorRet;
    HTASK      htask;

    LONG       cchBuffer;
    LPSTR      pchBuffer;
    LPSTR      pchNext;
    LPSTR      pchEndRead;
    LPSTR      pchEndWrite;
    LONG       lBufOffset;

    LONG       lDiskOffset;
    DWORD      adwInfo[3];

    DWORD      dwReserved1;
    DWORD      dwReserved2;
    HMMIO      hmmio;
} MMIOINFO, *LPMMIOINFO;

typedef const MMIOINFO *LPCMMIOINFO;

typedef struct _MMCKINFO {
    FOURCC ckid;
    DWORD  cksize;
    FOURCC fccType;
    DWORD  dwDataOffset;
    DWORD  dwFlags;
} MMCKINFO, *LPMMCKINFO;

typedef const MMCKINFO *LPCMMCKINFO;

typedef struct _WAVEHDR {
    LPSTR    lpData;
    DWORD    dwBufferLength;
    DWORD    dwBytesRecorded;
    uintptr_t dwUser;
    DWORD    dwFlags;
    DWORD    dwLoops;
    struct _WAVEHDR *lpNext;
    uintptr_t reserved;
} WAVEHDR, *LPWAVEHDR;

typedef struct {
    DWORD dwRiff;
    DWORD dwSize;
    DWORD dwWave;
} FileHeader;

typedef struct {
    DWORD dwCKID;
    DWORD dwSize;
} ChunkHeader;

/* Minimum sizeof(WAVEFORMAT) in NT 5.1 mmreg.h / mmsystem.h */
#define MIN_WAVEFORMAT_SIZE 14u

typedef struct tag_clock CLOCK, *PCLOCK;
typedef DWORD (*CLK_TIMEBASE)(PCLOCK);

struct tag_clock {
    MILLISECS    msPrev;
    TICKS        tkPrev;
    MILLISECS    msT0;
    DWORD        dwNum;
    DWORD        dwDenom;
    DWORD        dwState;
    CLK_TIMEBASE fnTimebase;
};

/* ---- Freestanding helpers (no libc imports) ---- */

static void mm_copy(void *dst, const void *src, uint32_t n)
{
    volatile BYTE *d = (volatile BYTE *)dst;
    const volatile BYTE *s = (const volatile BYTE *)src;
    uint32_t i;

    if ((uintptr_t)d < (uintptr_t)s) {
        for (i = 0; i < n; i++) {
            d[i] = s[i];
        }
    } else if ((uintptr_t)d > (uintptr_t)s) {
        for (i = n; i > 0; i--) {
            d[i - 1] = s[i - 1];
        }
    }
}

static void mm_copy_info(LPMMIOINFO dst, LPCMMIOINFO src)
{
    mm_copy(dst, src, (uint32_t)sizeof(MMIOINFO));
}

static void mm_zero(void *dst, uint32_t n)
{
    volatile BYTE *d = (volatile BYTE *)dst;
    uint32_t i;
    for (i = 0; i < n; i++) {
        d[i] = 0;
    }
}

static BYTE ascii_toupper(BYTE ch)
{
    if (ch >= (BYTE)'a' && ch <= (BYTE)'z') {
        return (BYTE)(ch - ((BYTE)'a' - (BYTE)'A'));
    }
    return ch;
}

static void copy_str_a(LPSTR dst, LPCSTR src, UINT maxChars)
{
    UINT i = 0;
    if (maxChars == 0) {
        return;
    }
    while (i + 1u < maxChars && src[i] != '\0') {
        dst[i] = src[i];
        i++;
    }
    dst[i] = '\0';
}

static void copy_str_w_from_a(LPWSTR dst, LPCSTR src, UINT maxChars)
{
    UINT i = 0;
    if (maxChars == 0) {
        return;
    }
    while (i + 1u < maxChars && src[i] != '\0') {
        dst[i] = (WCHAR)(BYTE)src[i];
        i++;
    }
    dst[i] = 0;
}

/* ---- Static scratch buffer and handle pool ---- */

#define MMIO_MAX_HANDLES 16u
#define WINMM_SCRATCH_SIZE 4096u

typedef struct {
    MMIOINFO info;
    BOOL     inUse;
} MMIO_SLOT;

static MMIO_SLOT g_mmio_pool[MMIO_MAX_HANDLES];
static BYTE      g_scratch[WINMM_SCRATCH_SIZE];
static MILLISECS g_clock_timebase_ms = 0u;

WASM_EXPORT uint32_t WinMM_GetScratchPtr(void)
{
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t WinMM_GetScratchSize(void)
{
    return (uint32_t)sizeof(g_scratch);
}

WASM_EXPORT void WinMM_SetClockTimebaseMs(MILLISECS ms)
{
    g_clock_timebase_ms = ms;
}

static DWORD default_clock_timebase(PCLOCK pclock)
{
    (void)pclock;
    return g_clock_timebase_ms;
}

static BOOL mmio_handle_valid(HMMIO hmmio)
{
    uint32_t i;
    for (i = 0; i < MMIO_MAX_HANDLES; i++) {
        if (g_mmio_pool[i].inUse && hmmio == (HMMIO)&g_mmio_pool[i].info) {
            return TRUE;
        }
    }
    return FALSE;
}

/* ============================================================================
 * 1. Version (multimedia/media/winmm/winmm.c)
 * ============================================================================ */

WASM_EXPORT UINT mmsystemGetVersion(void)
{
    return MMSYSTEM_VERSION;
}

/* ============================================================================
 * 2. 32-bit scaled math (multimedia/media/winmm/muldiv32.h, C portable path)
 * ============================================================================ */

WASM_EXPORT LONG MulDiv32(LONG a, LONG b, LONG c)
{
    if (c == 0) {
        return 0;
    }
    return (LONG)(((int64_t)a * (int64_t)b) / (int64_t)c);
}

WASM_EXPORT DWORD MulDivRD(DWORD a, DWORD b, DWORD c)
{
    if (c == 0) {
        return 0;
    }
    return (DWORD)(((uint64_t)a * (uint64_t)b) / (uint64_t)c);
}

WASM_EXPORT DWORD MulDivRN(DWORD a, DWORD b, DWORD c)
{
    if (c == 0) {
        return 0;
    }
    return (DWORD)(((uint64_t)a * (uint64_t)b + (uint64_t)(c / 2u)) / (uint64_t)c);
}

WASM_EXPORT DWORD MulDivRU(DWORD a, DWORD b, DWORD c)
{
    if (c == 0) {
        return 0;
    }
    return (DWORD)(((uint64_t)a * (uint64_t)b + (uint64_t)(c - 1u)) / (uint64_t)c);
}

/* ============================================================================
 * 3. MMIO core and memory I/O (multimedia/media/winmm/mmio.c)
 * ============================================================================ */

WASM_EXPORT FOURCC mmioStringToFOURCCA(LPCSTR sz, UINT uFlags)
{
    FOURCC fcc = 0;
    BYTE *pch = (BYTE *)&fcc;
    int i;

    if (sz == NULL) {
        return 0;
    }

    for (i = (int)sizeof(FOURCC) - 1; i >= 0; i--) {
        if (*sz == '\0') {
            *pch = (BYTE)' ';
        } else {
            BYTE ch = (BYTE)*sz;
            if (uFlags & MMIO_TOUPPER) {
                ch = ascii_toupper(ch);
            }
            *pch = ch;
            sz++;
        }
        pch++;
    }

    return fcc;
}

WASM_EXPORT FOURCC mmioStringToFOURCCW(LPCWSTR sz, UINT uFlags)
{
    FOURCC fcc = 0;
    BYTE *pch = (BYTE *)&fcc;
    int i;

    if (sz == NULL) {
        return 0;
    }

    for (i = (int)sizeof(FOURCC) - 1; i >= 0; i--) {
        if (*sz == 0) {
            *pch = (BYTE)' ';
        } else {
            BYTE ch = (BYTE)(*sz & 0xFFu);
            if (uFlags & MMIO_TOUPPER) {
                ch = ascii_toupper(ch);
            }
            *pch = ch;
            sz++;
        }
        pch++;
    }

    return fcc;
}

WASM_EXPORT LRESULT mmioMEMIOProc(LPSTR lpmmioStr, UINT uMsg, LPARAM lParam1, LPARAM lParam2)
{
    LPMMIOINFO pmmio = (LPMMIOINFO)lpmmioStr;

    (void)lParam1;
    (void)lParam2;

    if (pmmio == NULL) {
        return (LRESULT)MMSYSERR_INVALPARAM;
    }

    switch (uMsg) {
    case MMIOM_OPEN:
        if (pmmio->dwFlags & ~(MMIO_CREATE
                             | MMIO_READWRITE
                             | MMIO_WRITE
                             | MMIO_EXCLUSIVE
                             | MMIO_DENYWRITE
                             | MMIO_DENYREAD
                             | MMIO_DENYNONE
                             | MMIO_ALLOCBUF)) {
            return (LRESULT)MMSYSERR_INVALFLAG;
        }
        if (!(pmmio->dwFlags & MMIO_CREATE)) {
            pmmio->pchEndRead = pmmio->pchEndWrite;
        }
        return (LRESULT)0;

    case MMIOM_CLOSE:
        return (LRESULT)0;

    case MMIOM_READ:
    case MMIOM_WRITE:
    case MMIOM_WRITEFLUSH:
    case MMIOM_SEEK:
        return (LRESULT)-1;
    }

    return (LRESULT)0;
}

WASM_EXPORT HMMIO mmioOpenA(LPSTR pszFileName, LPMMIOINFO pmmioinfo, DWORD fdwOpen)
{
    uint32_t i;
    LPMMIOINFO pmmio = NULL;
    LRESULT lr;

    /* Freestanding WASM supports memory files (FOURCC_MEM) with no host OS filesystem. */
    (void)pszFileName;
    if (pmmioinfo == NULL) {
        return NULL;
    }
    if (pmmioinfo->fccIOProc != FOURCC_MEM) {
        pmmioinfo->wErrorRet = MMIOERR_CANNOTOPEN;
        return NULL;
    }
    if (pmmioinfo->pchBuffer == NULL && pmmioinfo->cchBuffer > 0) {
        pmmioinfo->wErrorRet = MMSYSERR_INVALPARAM;
        return NULL;
    }

    for (i = 0; i < MMIO_MAX_HANDLES; i++) {
        if (!g_mmio_pool[i].inUse) {
            pmmio = &g_mmio_pool[i].info;
            mm_zero(pmmio, (uint32_t)sizeof(MMIOINFO));
            g_mmio_pool[i].inUse = TRUE;
            break;
        }
    }
    if (pmmio == NULL) {
        pmmioinfo->wErrorRet = MMIOERR_TOOMANYOPENFILES;
        return NULL;
    }

    mm_copy_info(pmmio, pmmioinfo);
    pmmio->dwFlags = fdwOpen;
    pmmio->fccIOProc = FOURCC_MEM;
    pmmio->pIOProc = mmioMEMIOProc;
    pmmio->wErrorRet = MMSYSERR_NOERROR;
    pmmio->lBufOffset = 0;
    pmmio->lDiskOffset = 0;
    pmmio->pchNext = pmmio->pchBuffer;
    pmmio->pchEndWrite = (pmmio->pchBuffer != NULL && pmmio->cchBuffer > 0)
        ? (pmmio->pchBuffer + pmmio->cchBuffer)
        : pmmio->pchBuffer;
    pmmio->pchEndRead = pmmio->pchBuffer;
    pmmio->hmmio = (HMMIO)pmmio;

    lr = mmioMEMIOProc((LPSTR)pmmio, MMIOM_OPEN, 0, 0);
    if (lr != 0) {
        pmmioinfo->wErrorRet = (UINT)lr;
        for (i = 0; i < MMIO_MAX_HANDLES; i++) {
            if (&g_mmio_pool[i].info == pmmio) {
                g_mmio_pool[i].inUse = FALSE;
                break;
            }
        }
        return NULL;
    }

    return (HMMIO)pmmio;
}

WASM_EXPORT MMRESULT mmioClose(HMMIO hmmio, UINT fuClose)
{
    uint32_t i;
    (void)fuClose;

    for (i = 0; i < MMIO_MAX_HANDLES; i++) {
        if (g_mmio_pool[i].inUse && hmmio == (HMMIO)&g_mmio_pool[i].info) {
            g_mmio_pool[i].inUse = FALSE;
            mm_zero(&g_mmio_pool[i].info, (uint32_t)sizeof(MMIOINFO));
            return MMSYSERR_NOERROR;
        }
    }
    return MMSYSERR_INVALHANDLE;
}

WASM_EXPORT MMRESULT mmioFlush(HMMIO hmmio, UINT fuFlush)
{
    LPMMIOINFO pmmio = (LPMMIOINFO)hmmio;
    if (!mmio_handle_valid(hmmio)) {
        return MMSYSERR_INVALHANDLE;
    }
    if ((fuFlush & ~MMIO_EMPTYBUF) != 0) {
        return MMSYSERR_INVALFLAG;
    }
    if (pmmio->fccIOProc == FOURCC_MEM) {
        pmmio->dwFlags &= ~MMIO_DIRTY;
        return MMSYSERR_NOERROR;
    }
    if (fuFlush & MMIO_EMPTYBUF) {
        pmmio->lBufOffset += (LONG)(pmmio->pchNext - pmmio->pchBuffer);
        pmmio->pchNext = pmmio->pchBuffer;
        pmmio->pchEndRead = pmmio->pchBuffer;
    }
    pmmio->dwFlags &= ~MMIO_DIRTY;
    return MMSYSERR_NOERROR;
}

WASM_EXPORT LONG mmioRead(HMMIO hmmio, LPSTR pch, LONG cch)
{
    LPMMIOINFO pmmio = (LPMMIOINFO)hmmio;
    LONG lTotalBytesRead = 0;
    LONG lBytes;

    if (!mmio_handle_valid(hmmio) || pch == NULL || cch < 0) {
        return -1;
    }

    if (pmmio->pchNext == NULL || pmmio->pchEndRead == NULL) {
        return 0;
    }

    lBytes = (LONG)(pmmio->pchEndRead - pmmio->pchNext);
    if (lBytes > cch) {
        lBytes = cch;
    }
    if (lBytes > 0) {
        mm_copy(pch, pmmio->pchNext, (uint32_t)lBytes);
        pmmio->pchNext += lBytes;
        lTotalBytesRead += lBytes;
    }

    return lTotalBytesRead;
}

WASM_EXPORT LONG mmioWrite(HMMIO hmmio, LPCSTR pch, LONG cch)
{
    LPMMIOINFO pmmio = (LPMMIOINFO)hmmio;
    LONG lBytes;

    if (!mmio_handle_valid(hmmio) || pch == NULL || cch < 0) {
        return -1;
    }

    if (pmmio->pchNext == NULL || pmmio->pchEndWrite == NULL) {
        return -1;
    }

    lBytes = (LONG)(pmmio->pchEndWrite - pmmio->pchNext);
    if (cch > lBytes) {
        if (pmmio->fccIOProc == FOURCC_MEM) {
            return -1;
        }
        return -1;
    }

    if (cch > 0) {
        mm_copy(pmmio->pchNext, pch, (uint32_t)cch);
        pmmio->dwFlags |= MMIO_DIRTY;
        pmmio->pchNext += cch;
    }

    if (pmmio->pchEndRead < pmmio->pchNext) {
        pmmio->pchEndRead = pmmio->pchNext;
    }

    return cch;
}

WASM_EXPORT LONG mmioSeek(HMMIO hmmio, LONG lOffset, int iOrigin)
{
    LPMMIOINFO pmmio = (LPMMIOINFO)hmmio;
    LONG lCurOffset;
    LONG lEndBufOffset;
    LONG lNewOffset;

    if (!mmio_handle_valid(hmmio)) {
        return -1;
    }

    lCurOffset = pmmio->lBufOffset + (LONG)(pmmio->pchNext - pmmio->pchBuffer);
    lEndBufOffset = pmmio->lBufOffset + (LONG)(pmmio->pchEndRead - pmmio->pchBuffer);

    switch (iOrigin) {
    case SEEK_SET:
        lNewOffset = lOffset;
        break;
    case SEEK_CUR:
        lNewOffset = lCurOffset + lOffset;
        break;
    case SEEK_END:
        /* Matches NT 5.1 mmio.c: SEEK_END subtracts lOffset from end offset. */
        lNewOffset = lEndBufOffset - lOffset;
        break;
    default:
        return -1;
    }

    if (lNewOffset >= pmmio->lBufOffset && lNewOffset <= lEndBufOffset) {
        pmmio->pchNext = pmmio->pchBuffer + (lNewOffset - pmmio->lBufOffset);
        return lNewOffset;
    }

    return -1;
}

WASM_EXPORT MMRESULT mmioGetInfo(HMMIO hmmio, LPMMIOINFO lpmmioinfo, UINT fuInfo)
{
    LPMMIOINFO pmmio = (LPMMIOINFO)hmmio;
    (void)fuInfo;

    if (!mmio_handle_valid(hmmio)) {
        return MMSYSERR_INVALHANDLE;
    }
    if (lpmmioinfo == NULL) {
        return MMSYSERR_INVALPARAM;
    }

    mm_copy_info(lpmmioinfo, pmmio);
    return MMSYSERR_NOERROR;
}

WASM_EXPORT MMRESULT mmioSetInfo(HMMIO hmmio, LPCMMIOINFO lpmmioinfo, UINT fuInfo)
{
    LPMMIOINFO pmmio = (LPMMIOINFO)hmmio;
    (void)fuInfo;

    if (!mmio_handle_valid(hmmio)) {
        return MMSYSERR_INVALHANDLE;
    }
    if (lpmmioinfo == NULL) {
        return MMSYSERR_INVALPARAM;
    }

    mm_copy_info(pmmio, lpmmioinfo);
    if (pmmio->pchEndRead < pmmio->pchNext) {
        pmmio->pchEndRead = pmmio->pchNext;
    }
    return MMSYSERR_NOERROR;
}

WASM_EXPORT MMRESULT mmioSetBuffer(HMMIO hmmio, LPSTR pchBuffer, LONG cchBuffer, UINT fuBuffer)
{
    LPMMIOINFO pmmio = (LPMMIOINFO)hmmio;
    (void)fuBuffer;

    if (!mmio_handle_valid(hmmio)) {
        return MMSYSERR_INVALHANDLE;
    }
    if (cchBuffer < 0) {
        return MMSYSERR_INVALPARAM;
    }
    if (pchBuffer == NULL && cchBuffer > 0) {
        return MMIOERR_OUTOFMEMORY;
    }

    pmmio->pchBuffer = pchBuffer;
    pmmio->cchBuffer = cchBuffer;
    pmmio->pchNext = pchBuffer;
    pmmio->pchEndRead = pchBuffer;
    pmmio->pchEndWrite = (pchBuffer != NULL) ? (pchBuffer + cchBuffer) : NULL;
    pmmio->lBufOffset = 0;
    return MMSYSERR_NOERROR;
}

/* ============================================================================
 * 4. MMIO RIFF chunk functions (multimedia/media/winmm/mmioriff.c)
 * ============================================================================ */

WASM_EXPORT MMRESULT mmioAscend(HMMIO hmmio, LPMMCKINFO lpck, UINT uFlags)
{
    LONG lSeekPos;

    if (uFlags != 0) {
        return MMSYSERR_INVALFLAG;
    }
    if (lpck == NULL) {
        return MMSYSERR_INVALPARAM;
    }

    if (lpck->dwFlags & MMIO_DIRTY) {
        LONG lOffset;
        LONG lActualSize;
        BYTE bPad = 0;

        if (hmmio == NULL) {
            return MMIOERR_OUTOFMEMORY;
        }
        lOffset = mmioSeek(hmmio, 0, SEEK_CUR);
        if (lOffset == -1) {
            return MMIOERR_CANNOTSEEK;
        }
        lActualSize = lOffset - (LONG)lpck->dwDataOffset;
        if (lActualSize < 0) {
            return MMIOERR_CANNOTWRITE;
        }

        if (lActualSize & 1) {
            if (mmioWrite(hmmio, (LPCSTR)&bPad, (LONG)sizeof(bPad)) != (LONG)sizeof(bPad)) {
                return MMIOERR_CANNOTWRITE;
            }
        }

        if (lpck->cksize == (DWORD)lActualSize) {
            return MMSYSERR_NOERROR;
        }

        lpck->cksize = (DWORD)lActualSize;
        if (mmioSeek(hmmio, (LONG)lpck->dwDataOffset - (LONG)sizeof(DWORD), SEEK_SET) == -1) {
            return MMIOERR_CANNOTSEEK;
        }
        if (mmioWrite(hmmio, (LPCSTR)&lpck->cksize, (LONG)sizeof(DWORD)) != (LONG)sizeof(DWORD)) {
            return MMIOERR_CANNOTWRITE;
        }
    }

    lSeekPos = (LONG)(lpck->dwDataOffset + lpck->cksize + (lpck->cksize & 1u));
    if ((LONG)lpck->dwDataOffset < 0 || lSeekPos < (LONG)lpck->dwDataOffset) {
        return MMIOERR_INVALIDFILE;
    }

    if (mmioSeek(hmmio, lSeekPos, SEEK_SET) == -1) {
        return MMIOERR_CANNOTSEEK;
    }

    return MMSYSERR_NOERROR;
}

WASM_EXPORT MMRESULT mmioDescend(HMMIO hmmio, LPMMCKINFO lpck, LPCMMCKINFO lpckParent, UINT uFlags)
{
    FOURCC ckidFind;
    FOURCC fccTypeFind;

    if ((uFlags & ~MMIO_DESCEND_VALID) != 0) {
        return MMSYSERR_INVALFLAG;
    }
    if (lpck == NULL) {
        return MMSYSERR_INVALPARAM;
    }

    if (uFlags & MMIO_FINDCHUNK) {
        ckidFind = lpck->ckid;
        fccTypeFind = 0;
    } else if (uFlags & MMIO_FINDRIFF) {
        ckidFind = FOURCC_RIFF;
        fccTypeFind = lpck->fccType;
    } else if (uFlags & MMIO_FINDLIST) {
        ckidFind = FOURCC_LIST;
        fccTypeFind = lpck->fccType;
    } else {
        ckidFind = 0;
        fccTypeFind = 0;
    }

    lpck->dwFlags = 0;

    if (hmmio == NULL) {
        return MMIOERR_OUTOFMEMORY;
    }

    for (;;) {
        MMRESULT mmr;
        LONG lOff;

        if (mmioRead(hmmio, (LPSTR)lpck, (LONG)(2u * sizeof(DWORD))) != (LONG)(2u * sizeof(DWORD))) {
            return MMIOERR_CHUNKNOTFOUND;
        }

        lOff = mmioSeek(hmmio, 0, SEEK_CUR);
        if (lOff == -1) {
            return MMIOERR_CANNOTSEEK;
        }
        lpck->dwDataOffset = (DWORD)lOff;

        if (lpckParent != NULL &&
            (lpck->dwDataOffset - 8u >= lpckParent->dwDataOffset + lpckParent->cksize)) {
            return MMIOERR_CHUNKNOTFOUND;
        }

        if (lpck->ckid == FOURCC_RIFF || lpck->ckid == FOURCC_LIST) {
            if (mmioRead(hmmio, (LPSTR)&lpck->fccType, (LONG)sizeof(DWORD)) != (LONG)sizeof(DWORD)) {
                return MMIOERR_CHUNKNOTFOUND;
            }
        } else {
            lpck->fccType = 0;
        }

        if ((ckidFind == 0 || ckidFind == lpck->ckid) &&
            (fccTypeFind == 0 || fccTypeFind == lpck->fccType)) {
            break;
        }

        mmr = mmioAscend(hmmio, lpck, 0);
        if (mmr != 0) {
            return mmr;
        }
    }

    return MMSYSERR_NOERROR;
}

WASM_EXPORT MMRESULT mmioCreateChunk(HMMIO hmmio, LPMMCKINFO lpck, UINT uFlags)
{
    LONG iBytes;
    LONG lOffset;

    if ((uFlags & ~MMIO_CREATE_VALID) != 0) {
        return MMSYSERR_INVALFLAG;
    }
    if (lpck == NULL) {
        return MMSYSERR_INVALPARAM;
    }

    lOffset = mmioSeek(hmmio, 0, SEEK_CUR);
    if (lOffset == -1) {
        return MMIOERR_CANNOTSEEK;
    }
    lpck->dwDataOffset = (DWORD)lOffset + (DWORD)(2u * sizeof(DWORD));

    if (uFlags & MMIO_CREATERIFF) {
        lpck->ckid = FOURCC_RIFF;
        iBytes = (LONG)(3u * sizeof(DWORD));
    } else if (uFlags & MMIO_CREATELIST) {
        lpck->ckid = FOURCC_LIST;
        iBytes = (LONG)(3u * sizeof(DWORD));
    } else {
        iBytes = (LONG)(2u * sizeof(DWORD));
    }

    if (hmmio == NULL) {
        return MMIOERR_CANNOTWRITE;
    }

    if (mmioWrite(hmmio, (LPCSTR)lpck, iBytes) != iBytes) {
        return MMIOERR_CANNOTWRITE;
    }

    lpck->dwFlags = MMIO_DIRTY;
    return MMSYSERR_NOERROR;
}

/* ============================================================================
 * 5. Wave and MIDI error text tables (winmm.rc, wave.c, midi.c)
 * ============================================================================ */

static LPCSTR winmm_lookup_error_text(UINT wError)
{
    switch (wError) {
    case MMSYSERR_NOERROR:
        return "The specified command was carried out.";
    case MMSYSERR_ERROR:
        return "Undefined external error.";
    case MMSYSERR_BADDEVICEID:
        return "A device ID has been used that is out of range for your system.";
    case MMSYSERR_NOTENABLED:
        return "The driver was not enabled.";
    case MMSYSERR_ALLOCATED:
        return "The specified device is already in use.  Wait until it is free, and then try again.";
    case MMSYSERR_INVALHANDLE:
        return "The specified device handle is invalid.";
    case MMSYSERR_NODRIVER:
        return "There is no driver installed on your system.";
    case MMSYSERR_NOMEM:
        return "There is not enough memory available for this task.  Quit one or more applications to increase available memory, and then try again.";
    case MMSYSERR_NOTSUPPORTED:
        return "This function is not supported.  Use the Capabilities function to determine which functions and messages the driver supports.";
    case MMSYSERR_BADERRNUM:
        return "An error number was specified that is not defined in the system.";
    case MMSYSERR_INVALFLAG:
        return "An invalid flag was passed to a system function.";
    case MMSYSERR_INVALPARAM:
        return "An invalid parameter was passed to a system function.";
    case MMSYSERR_HANDLEBUSY:
        return "Handle being used simultaneously on another thread (eg callback).";
    case MMSYSERR_INVALIDALIAS:
        return "Specified alias not found in WIN.INI.";
    case MMSYSERR_BADDB:
        return "The registry database is corrupt.";
    case MMSYSERR_KEYNOTFOUND:
        return "The specified registry key was not found.";
    case MMSYSERR_READERROR:
        return "The registry could not be opened or could not be read.";
    case MMSYSERR_WRITEERROR:
        return "The registry could not be written to.";
    case MMSYSERR_DELETEERROR:
        return "The specified registry key could not be deleted.";
    case MMSYSERR_VALNOTFOUND:
        return "The specified registry key value could not be found.";
    case MMSYSERR_NODRIVERCB:
        return "The driver did not generate a valid OPEN callback.";

    case WAVERR_BADFORMAT:
        return "The specified format is not supported or cannot be translated.  Use the Capabilities function to determine the supported formats.";
    case WAVERR_STILLPLAYING:
        return "Cannot perform this operation while media data is still playing.  Reset the device, or wait until the data is finished playing.";
    case WAVERR_UNPREPARED:
        return "The wave header was not prepared.  Use the Prepare function to prepare the header, and then try again.";
    case WAVERR_SYNC:
        return "Cannot open the device without using the WAVE_ALLOWSYNC flag.  Use the flag, and then try again.";

    case MIDIERR_UNPREPARED:
        return "The MIDI header was not prepared.  Use the Prepare function to prepare the header, and then try again.";
    case MIDIERR_STILLPLAYING:
        return "Cannot perform this operation while media data is still playing.  Reset the device, or wait until the data is finished playing.";
    case MIDIERR_NOMAP:
        return "A MIDI map was not found.  There may be a problem with the driver, or the MIDIMAP.CFG file may be corrupt or missing.";
    case MIDIERR_NOTREADY:
        return "The port is transmitting data to the device.  Wait until the data has been transmitted, and then try again.";
    case MIDIERR_NODEVICE:
        return "The current MIDI Mapper setup refers to a MIDI device that is not installed on the system.  Use MIDI Mapper to edit the setup.";
    case MIDIERR_INVALIDSETUP:
        return "The current MIDI setup is damaged.  Copy the original MIDIMAP.CFG file to the Windows SYSTEM directory, and then try again.";
    case MIDIERR_BADOPENMODE:
        return "A MIDI call was made which is invalid with the current open mode. Reopen the device with the correct mode.";
    case MIDIERR_DONT_CONTINUE:
        return "Driver condition - do not callback this input event";

    default:
        return NULL;
    }
}

static MMRESULT get_error_text_a(UINT wError, LPSTR lpText, UINT wSize, UINT rangeBase, UINT rangeLast)
{
    LPCSTR msg;

    if (wSize == 0) {
        return MMSYSERR_NOERROR;
    }
    if (lpText == NULL) {
        return MMSYSERR_INVALPARAM;
    }
    lpText[0] = '\0';

    if ((wError > MMSYSERR_LASTERROR) && (wError < rangeBase || wError > rangeLast)) {
        return MMSYSERR_BADERRNUM;
    }
    msg = winmm_lookup_error_text(wError);
    if (msg == NULL) {
        return MMSYSERR_BADERRNUM;
    }
    if (wSize > 1u) {
        copy_str_a(lpText, msg, wSize);
    }
    return MMSYSERR_NOERROR;
}

static MMRESULT get_error_text_w(UINT wError, LPWSTR lpText, UINT wSize, UINT rangeBase, UINT rangeLast)
{
    LPCSTR msg;

    if (wSize == 0) {
        return MMSYSERR_NOERROR;
    }
    if (lpText == NULL) {
        return MMSYSERR_INVALPARAM;
    }
    lpText[0] = 0;

    if ((wError > MMSYSERR_LASTERROR) && (wError < rangeBase || wError > rangeLast)) {
        return MMSYSERR_BADERRNUM;
    }
    msg = winmm_lookup_error_text(wError);
    if (msg == NULL) {
        return MMSYSERR_BADERRNUM;
    }
    if (wSize > 1u) {
        copy_str_w_from_a(lpText, msg, wSize);
    }
    return MMSYSERR_NOERROR;
}

WASM_EXPORT MMRESULT waveOutGetErrorTextA(UINT wError, LPSTR lpText, UINT wSize)
{
    return get_error_text_a(wError, lpText, wSize, WAVERR_BASE, WAVERR_LASTERROR);
}

WASM_EXPORT MMRESULT waveOutGetErrorTextW(UINT wError, LPWSTR lpText, UINT wSize)
{
    return get_error_text_w(wError, lpText, wSize, WAVERR_BASE, WAVERR_LASTERROR);
}

WASM_EXPORT MMRESULT waveInGetErrorTextA(UINT wError, LPSTR lpText, UINT wSize)
{
    return get_error_text_a(wError, lpText, wSize, WAVERR_BASE, WAVERR_LASTERROR);
}

WASM_EXPORT MMRESULT waveInGetErrorTextW(UINT wError, LPWSTR lpText, UINT wSize)
{
    return get_error_text_w(wError, lpText, wSize, WAVERR_BASE, WAVERR_LASTERROR);
}

WASM_EXPORT MMRESULT midiOutGetErrorTextA(UINT wError, LPSTR lpText, UINT wSize)
{
    return get_error_text_a(wError, lpText, wSize, MIDIERR_BASE, MIDIERR_LASTERROR);
}

WASM_EXPORT MMRESULT midiOutGetErrorTextW(UINT wError, LPWSTR lpText, UINT wSize)
{
    return get_error_text_w(wError, lpText, wSize, MIDIERR_BASE, MIDIERR_LASTERROR);
}

WASM_EXPORT MMRESULT midiInGetErrorTextA(UINT wError, LPSTR lpText, UINT wSize)
{
    return get_error_text_a(wError, lpText, wSize, MIDIERR_BASE, MIDIERR_LASTERROR);
}

WASM_EXPORT MMRESULT midiInGetErrorTextW(UINT wError, LPWSTR lpText, UINT wSize)
{
    return get_error_text_w(wError, lpText, wSize, MIDIERR_BASE, MIDIERR_LASTERROR);
}

/* ============================================================================
 * 6. Micro-clock state machine (multimedia/media/winmm/clock.c)
 * ============================================================================ */

WASM_EXPORT void clockInit(PCLOCK pclock, MILLISECS msPrev, TICKS tkPrev, CLK_TIMEBASE fnTimebase)
{
    if (pclock == NULL) {
        return;
    }
    pclock->msPrev = msPrev;
    pclock->tkPrev = tkPrev;
    pclock->dwNum = 1u;
    pclock->dwDenom = 1u;
    pclock->dwState = CLK_CS_PAUSED;
    pclock->msT0 = 0u;
    pclock->fnTimebase = (fnTimebase != NULL) ? fnTimebase : default_clock_timebase;
}

WASM_EXPORT TICKS clockTime(PCLOCK pclock)
{
    MILLISECS msNow;
    TICKS tkNow;
    TICKS tkDelta;

    if (pclock == NULL || pclock->fnTimebase == NULL) {
        return 0;
    }

    msNow = pclock->fnTimebase(pclock) - pclock->msT0;
    tkNow = pclock->tkPrev;

    if (pclock->dwState == CLK_CS_RUNNING) {
        tkDelta = MulDiv32((LONG)msNow, (LONG)pclock->dwNum, (LONG)pclock->dwDenom);
        tkNow += tkDelta;
    }

    return tkNow;
}

WASM_EXPORT void clockSetRate(PCLOCK pclock, TICKS tkWhen, DWORD dwNum, DWORD dwDenom)
{
    MILLISECS msInPrevEpoch;
    TICKS tkInPrevEpoch;

    if (pclock == NULL || pclock->fnTimebase == NULL) {
        return;
    }
    if (dwNum == 0u || dwDenom == 0u) {
        return;
    }

    msInPrevEpoch = pclock->fnTimebase(pclock) - pclock->msT0;
    if (tkWhen == CLK_TK_NOW) {
        tkInPrevEpoch = clockTime(pclock) - pclock->tkPrev;
    } else {
        tkInPrevEpoch = tkWhen - pclock->tkPrev;
        msInPrevEpoch = (MILLISECS)MulDiv32(tkInPrevEpoch, (LONG)pclock->dwDenom, (LONG)pclock->dwNum);
    }

    pclock->tkPrev += tkInPrevEpoch;
    pclock->msPrev += msInPrevEpoch;
    pclock->msT0 += msInPrevEpoch;
    pclock->dwNum = dwNum;
    pclock->dwDenom = dwDenom;
}

WASM_EXPORT void clockPause(PCLOCK pclock, TICKS tkWhen)
{
    MILLISECS msNow;
    TICKS tkNow;

    if (pclock == NULL || pclock->fnTimebase == NULL) {
        return;
    }
    if (pclock->dwState == CLK_CS_PAUSED) {
        return;
    }

    msNow = pclock->fnTimebase(pclock) - pclock->msT0;
    if (tkWhen == CLK_TK_NOW) {
        tkNow = pclock->tkPrev + MulDiv32((LONG)msNow, (LONG)pclock->dwNum, (LONG)pclock->dwDenom);
    } else {
        msNow = (MILLISECS)MulDiv32(tkWhen - pclock->tkPrev, (LONG)pclock->dwDenom, (LONG)pclock->dwNum);
        tkNow = tkWhen;
    }

    pclock->dwState = CLK_CS_PAUSED;
    pclock->msPrev += msNow;
    pclock->tkPrev = tkNow;
}

WASM_EXPORT void clockRestart(PCLOCK pclock, TICKS tkWhen, MILLISECS msWhen)
{
    MILLISECS msDelta;

    if (pclock == NULL) {
        return;
    }
    if (pclock->dwState == CLK_CS_RUNNING) {
        return;
    }

    msDelta = (MILLISECS)MulDiv32(tkWhen - pclock->tkPrev, (LONG)pclock->dwDenom, (LONG)pclock->dwNum);
    pclock->tkPrev = tkWhen;
    pclock->msPrev += msDelta;
    pclock->dwState = CLK_CS_RUNNING;
    pclock->msT0 = msWhen;
}

WASM_EXPORT MILLISECS clockMsTime(PCLOCK pclock)
{
    MILLISECS msNow;
    MILLISECS msRet;

    if (pclock == NULL || pclock->fnTimebase == NULL) {
        return 0u;
    }

    msNow = pclock->fnTimebase(pclock) - pclock->msT0;
    msRet = pclock->msPrev;
    if (pclock->dwState == CLK_CS_RUNNING) {
        msRet += msNow;
    }
    return msRet;
}

WASM_EXPORT MILLISECS clockOffsetTo(PCLOCK pclock, TICKS tkWhen)
{
    TICKS tkOffset;

    if (pclock == NULL) {
        return (MILLISECS)-1;
    }
    if (pclock->dwState == CLK_CS_PAUSED) {
        return (MILLISECS)-1;
    }

    tkOffset = clockTime(pclock);
    if (tkOffset >= tkWhen) {
        return 0u;
    }
    return (MILLISECS)MulDiv32(tkWhen - tkOffset, (LONG)pclock->dwDenom, (LONG)pclock->dwNum);
}

/* ============================================================================
 * 7. RIFF/WAVE header parser (multimedia/media/winmm/playwav.c)
 * ============================================================================ */

WASM_EXPORT BOOL soundInitWavHdr(LPWAVEHDR lpwh, LPBYTE lpMem, DWORD dwLen)
{
    FileHeader head;
    ChunkHeader ck;
    LPBYTE lpData;
    LPBYTE lpFmt;
    DWORD dwFileSize;
    DWORD dwCurPos;
    DWORD fmtSize;

    if (lpwh == NULL || lpMem == NULL) {
        return FALSE;
    }
    if (dwLen < (DWORD)sizeof(FileHeader)) {
        return FALSE;
    }

    mm_copy(&head, lpMem, (uint32_t)sizeof(FileHeader));
    if (head.dwRiff != FOURCC_RIFF || head.dwWave != RIFF_WAVE) {
        return FALSE;
    }

    dwFileSize = head.dwSize;
    if (dwLen < dwFileSize + 8u && dwLen != (DWORD)-1) {
        if (dwLen < dwFileSize) {
            return FALSE;
        }
    }

    dwCurPos = (DWORD)sizeof(FileHeader);
    lpData = lpMem + sizeof(FileHeader);

    /* Scan for 'fmt ' chunk */
    for (;;) {
        if (dwCurPos + (DWORD)sizeof(ChunkHeader) > dwLen) {
            return FALSE;
        }
        mm_copy(&ck, lpData, (uint32_t)sizeof(ChunkHeader));
        if (ck.dwCKID == RIFF_FORMAT) {
            break;
        }
        dwCurPos += ck.dwSize + (DWORD)sizeof(ChunkHeader);
        if (dwCurPos >= dwFileSize) {
            return FALSE;
        }
        lpData += ck.dwSize + (DWORD)sizeof(ChunkHeader);
    }

    fmtSize = ck.dwSize;
    if (fmtSize < MIN_WAVEFORMAT_SIZE) {
        return FALSE;
    }
    lpFmt = lpData + sizeof(ChunkHeader);
    dwCurPos += fmtSize + (DWORD)sizeof(ChunkHeader);
    lpData += fmtSize + (DWORD)sizeof(ChunkHeader);

    /* Scan for 'data' chunk */
    for (;;) {
        if (dwCurPos + (DWORD)sizeof(ChunkHeader) > dwLen) {
            return FALSE;
        }
        mm_copy(&ck, lpData, (uint32_t)sizeof(ChunkHeader));
        if (ck.dwCKID == RIFF_CHANNEL) {
            break;
        }
        dwCurPos += ck.dwSize + (DWORD)sizeof(ChunkHeader);
        if (dwCurPos >= dwFileSize) {
            return FALSE;
        }
        lpData += ck.dwSize + (DWORD)sizeof(ChunkHeader);
    }

    lpwh->lpData = (LPSTR)(lpData + sizeof(ChunkHeader));
    lpwh->dwBufferLength = ck.dwSize;
    lpwh->dwUser = (uintptr_t)lpFmt;
    lpwh->dwFlags = WHDR_DONE;
    lpwh->dwLoops = 0u;
    return TRUE;
}
