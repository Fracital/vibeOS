/*
 * NT 5.1 (Windows XP) dsound.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/dsound.h:
 *       DSERR_*, DSBCAPS_*, DSBSTATUS_*, DSBPLAY_*, DSBLOCK_*, DSCAPS_*,
 *       DSSCL_*, DSSPEAKER_*, DSBFREQUENCY_*, DSBPAN_*, DSBVOLUME_*,
 *       DSBSIZE_*, DS3DMODE_*, DSCAPS, DSBCAPS, DSBUFFERDESC, D3DVECTOR
 *   - multimedia/directx/dsound/dsound/decibels.c, decibels.h:
 *       tblDBTenthsToAmpFactor (exact 964 entries, -96.4 dB to -0.1 dB),
 *       DBToAmpFactor, AmpFactorToDB
 *   - multimedia/directx/dsound/dsound/misc.c:
 *       VolumePanToAttenuation, AttenuationToVolumePan, FillDsVolumePan,
 *       CountBits, PadCursor
 *   - multimedia/directx/dsound/dsound/dsvalid.c:
 *       IsValidPcmWfx, IsValidExtensibleWfx, IsValidWfx,
 *       IsValidDsBufferFlags, IsValidDsBufferDesc, IsValidDs3dBufferConeAngles
 *   - multimedia/directx/dsound/dsound/ds3d.cpp, ds3d.h:
 *       3D distance and cone attenuation, Pan3D volume and pan calculation,
 *       DS3DMODE_NORMAL / HEADRELATIVE / DISABLE, MUTE3DATMAXDISTANCE
 *   - multimedia/directx/dsound/dsound/grace.cpp, grace.h, dsbuf.cpp, dsobj.cpp:
 *       DirectSound object and buffer pools, ring buffer Lock/Unlock math,
 *       Play/Stop/GetStatus/GetCurrentPosition/SetCurrentPosition state machine,
 *       GetCaps, and software PCM8/PCM16 mono/stereo mixer with clamping
 *
 * Zero imports, static pools, freestanding C, plain ASCII only.
 * Any 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / DirectSound base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef int32_t  HRESULT;
typedef uint32_t UINT;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Return codes (public/sdk/inc/dsound.h) ---- */

#define _FACDS                      0x878u
#define MAKE_HRESULT(sev,fac,code)  ((HRESULT)(((DWORD)(sev)<<31)|((DWORD)(fac)<<16)|(DWORD)(code)))
#define MAKE_DSHRESULT(code)        MAKE_HRESULT(1, _FACDS, (code))

#define DS_OK                       ((HRESULT)0x00000000)
#define DS_NO_VIRTUALIZATION        MAKE_HRESULT(0, _FACDS, 10)
#define DSERR_ALLOCATED             MAKE_DSHRESULT(10)
#define DSERR_CONTROLUNAVAIL        MAKE_DSHRESULT(30)
#define DSERR_INVALIDPARAM          ((HRESULT)0x80070057u)
#define DSERR_INVALIDCALL           MAKE_DSHRESULT(50)
#define DSERR_GENERIC               ((HRESULT)0x80004005u)
#define DSERR_PRIOLEVELNEEDED       MAKE_DSHRESULT(70)
#define DSERR_OUTOFMEMORY           ((HRESULT)0x8007000Eu)
#define DSERR_BADFORMAT             MAKE_DSHRESULT(100)
#define DSERR_UNSUPPORTED           ((HRESULT)0x80004001u)
#define DSERR_NODRIVER              MAKE_DSHRESULT(120)
#define DSERR_ALREADYINITIALIZED    MAKE_DSHRESULT(130)
#define DSERR_BUFFERLOST            MAKE_DSHRESULT(150)
#define DSERR_UNINITIALIZED         MAKE_DSHRESULT(170)
#define DSERR_BUFFERTOOSMALL        MAKE_DSHRESULT(180)
#define DSERR_DS8_REQUIRED          MAKE_DSHRESULT(190)

/* ---- DirectSound constants (public/sdk/inc/dsound.h) ---- */

#define WAVE_FORMAT_PCM             0x0001u
#define WAVE_FORMAT_EXTENSIBLE      0xFFFEu

#define DSCAPS_PRIMARYMONO          0x00000001u
#define DSCAPS_PRIMARYSTEREO        0x00000002u
#define DSCAPS_PRIMARY8BIT          0x00000004u
#define DSCAPS_PRIMARY16BIT         0x00000008u
#define DSCAPS_CONTINUOUSRATE       0x00000010u
#define DSCAPS_EMULDRIVER           0x00000020u
#define DSCAPS_CERTIFIED            0x00000040u
#define DSCAPS_SECONDARYMONO        0x00000100u
#define DSCAPS_SECONDARYSTEREO      0x00000200u
#define DSCAPS_SECONDARY8BIT        0x00000400u
#define DSCAPS_SECONDARY16BIT       0x00000800u

#define DSSCL_NORMAL                0x00000001u
#define DSSCL_PRIORITY              0x00000002u
#define DSSCL_EXCLUSIVE             0x00000003u
#define DSSCL_WRITEPRIMARY          0x00000004u

#define DSSPEAKER_DIRECTOUT         0x00000000u
#define DSSPEAKER_HEADPHONE         0x00000001u
#define DSSPEAKER_MONO              0x00000002u
#define DSSPEAKER_QUAD              0x00000003u
#define DSSPEAKER_STEREO            0x00000004u
#define DSSPEAKER_SURROUND          0x00000005u
#define DSSPEAKER_5POINT1           0x00000006u
#define DSSPEAKER_7POINT1           0x00000007u

#define DSSPEAKER_GEOMETRY_MIN      0x00000005u
#define DSSPEAKER_GEOMETRY_NARROW   0x0000000Au
#define DSSPEAKER_GEOMETRY_WIDE     0x00000014u
#define DSSPEAKER_GEOMETRY_MAX      0x000000B4u
#define DSSPEAKER_COMBINED(c, g)    ((DWORD)(((BYTE)(c)) | ((DWORD)((BYTE)(g))) << 16))
#define DSSPEAKER_CONFIG(a)         ((BYTE)(a))
#define DSSPEAKER_GEOMETRY(a)       ((BYTE)(((DWORD)(a) >> 16) & 0x00FFu))

#define DSBCAPS_PRIMARYBUFFER       0x00000001u
#define DSBCAPS_STATIC              0x00000002u
#define DSBCAPS_LOCHARDWARE         0x00000004u
#define DSBCAPS_LOCSOFTWARE         0x00000008u
#define DSBCAPS_CTRL3D              0x00000010u
#define DSBCAPS_CTRLFREQUENCY       0x00000020u
#define DSBCAPS_CTRLPAN             0x00000040u
#define DSBCAPS_CTRLVOLUME          0x00000080u
#define DSBCAPS_CTRLPOSITIONNOTIFY  0x00000100u
#define DSBCAPS_CTRLFX              0x00000200u
#define DSBCAPS_STICKYFOCUS         0x00004000u
#define DSBCAPS_GLOBALFOCUS         0x00008000u
#define DSBCAPS_GETCURRENTPOSITION2 0x00010000u
#define DSBCAPS_MUTE3DATMAXDISTANCE 0x00020000u
#define DSBCAPS_LOCDEFER            0x00040000u

#define DSBCAPS_LOCMASK             (DSBCAPS_LOCHARDWARE | DSBCAPS_LOCSOFTWARE)
#define DSBCAPS_VALIDFLAGS          0x0007C3FFu

#define DSBPLAY_LOOPING             0x00000001u
#define DSBPLAY_LOCHARDWARE         0x00000002u
#define DSBPLAY_LOCSOFTWARE         0x00000004u
#define DSBPLAY_VALIDFLAGS          0x0000003Fu

#define DSBSTATUS_PLAYING           0x00000001u
#define DSBSTATUS_BUFFERLOST        0x00000002u
#define DSBSTATUS_LOOPING           0x00000004u
#define DSBSTATUS_LOCHARDWARE       0x00000008u
#define DSBSTATUS_LOCSOFTWARE       0x00000010u
#define DSBSTATUS_TERMINATED        0x00000020u

#define DSBLOCK_FROMWRITECURSOR     0x00000001u
#define DSBLOCK_ENTIREBUFFER        0x00000002u
#define DSBLOCK_VALIDFLAGS          (DSBLOCK_FROMWRITECURSOR | DSBLOCK_ENTIREBUFFER)

#define DSBFREQUENCY_MIN            100u
#define DSBFREQUENCY_MAX            100000u
#define DSBFREQUENCY_ORIGINAL       0u

#define DSBPAN_LEFT                 (-10000)
#define DSBPAN_CENTER               0
#define DSBPAN_RIGHT                10000

#define DSBVOLUME_MIN               (-10000)
#define DSBVOLUME_MAX               0

#define DSBSIZE_MIN                 4u
#define DSBSIZE_MAX                 0x0FFFFFFFu
#define DSBSIZE_FX_MIN              150u

#define DS3DMODE_NORMAL             0u
#define DS3DMODE_HEADRELATIVE       1u
#define DS3DMODE_DISABLE            2u

#define DSVERSION_INITIAL           0u
#define DSVERSION_DX7               7u
#define DSVERSION_DX8               8u

/* From ds3d.h */
#define PAN3D_HRTF_ADJUSTMENT       500
#define HW_WRITE_CURSOR_MSEC_PAD    10

#define BETWEEN(v, lo, hi) ((v) < (lo) ? (lo) : ((v) > (hi) ? (hi) : (v)))

/* ---- Structs matching NT 5.1 layout (32-bit wasm32) ---- */

typedef struct _DS_GUID {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} DS_GUID;

typedef struct _DS_WAVEFORMATEX {
    WORD  wFormatTag;
    WORD  nChannels;
    DWORD nSamplesPerSec;
    DWORD nAvgBytesPerSec;
    WORD  nBlockAlign;
    WORD  wBitsPerSample;
    WORD  cbSize;
} DS_WAVEFORMATEX;

typedef struct _DS_WAVEFORMATEXTENSIBLE {
    DS_WAVEFORMATEX Format;
    WORD            wValidBitsPerSample;
    DWORD           dwChannelMask;
    DS_GUID         SubFormat;
} DS_WAVEFORMATEXTENSIBLE;

typedef struct _DS_BUFFERDESC {
    DWORD   dwSize;
    DWORD   dwFlags;
    DWORD   dwBufferBytes;
    DWORD   dwReserved;
    DWORD   lpwfxFormatOffset; /* pointer/offset in wasm memory when called from C/JS */
    DS_GUID guid3DAlgorithm;
} DS_BUFFERDESC;

typedef struct _DS_DSCAPS {
    DWORD dwSize;
    DWORD dwFlags;
    DWORD dwMinSecondarySampleRate;
    DWORD dwMaxSecondarySampleRate;
    DWORD dwPrimaryBuffers;
    DWORD dwMaxHwMixingAllBuffers;
    DWORD dwMaxHwMixingStaticBuffers;
    DWORD dwMaxHwMixingStreamingBuffers;
    DWORD dwFreeHwMixingAllBuffers;
    DWORD dwFreeHwMixingStaticBuffers;
    DWORD dwFreeHwMixingStreamingBuffers;
    DWORD dwMaxHw3DAllBuffers;
    DWORD dwMaxHw3DStaticBuffers;
    DWORD dwMaxHw3DStreamingBuffers;
    DWORD dwFreeHw3DAllBuffers;
    DWORD dwFreeHw3DStaticBuffers;
    DWORD dwFreeHw3DStreamingBuffers;
    DWORD dwTotalHwMemBytes;
    DWORD dwFreeHwMemBytes;
    DWORD dwMaxContigFreeHwMemBytes;
    DWORD dwUnlockTransferRateHwBuffers;
    DWORD dwPlayCpuOverheadSwBuffers;
    DWORD dwReserved1;
    DWORD dwReserved2;
} DS_DSCAPS;

typedef struct _DS_DSBCAPS {
    DWORD dwSize;
    DWORD dwFlags;
    DWORD dwBufferBytes;
    DWORD dwUnlockTransferRate;
    DWORD dwPlayCpuOverhead;
} DS_DSBCAPS;

typedef struct _DS_VOLUMEPAN {
    LONG  lVolume;
    LONG  lPan;
    DWORD dwTotalLeftAmpFactor;
    DWORD dwTotalRightAmpFactor;
    DWORD dwVolAmpFactor;
    DWORD dwPanLeftAmpFactor;
    DWORD dwPanRightAmpFactor;
} DS_VOLUMEPAN;

typedef struct _DS_VEC3 {
    float x;
    float y;
    float z;
} DS_VEC3;

typedef struct _DS_3DLISTENER {
    DS_VEC3 pos;
    DS_VEC3 vel;
    DS_VEC3 orient_front;
    DS_VEC3 orient_top;
    float   flDistanceFactor;
    float   flRolloffFactor;
    float   flDopplerFactor;
} DS_3DLISTENER;

typedef struct _DS_3DBUFFER {
    DS_VEC3 pos;
    DS_VEC3 vel;
    DS_VEC3 cone_orient;
    DWORD   dwInsideConeAngle;
    DWORD   dwOutsideConeAngle;
    LONG    lConeOutsideVolume;
    float   flMinDistance;
    float   flMaxDistance;
    DWORD   dwMode;
} DS_3DBUFFER;

/* ---- Freestanding memory helpers ---- */

static void ds_zero(void *dst, uint32_t n) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void ds_copy(void *dst, const void *src, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static int ds_is_null_guid(const DS_GUID *g) {
    const BYTE *p = (const BYTE *)g;
    uint32_t i;
    for (i = 0; i < sizeof(DS_GUID); i++) {
        if (p[i] != 0) {
            return 0;
        }
    }
    return 1;
}

/* ---- Decibel table from NT 5.1 decibels.c (-96.4 dB to -0.1 dB) ---- */

static const uint16_t tblDBTenthsToAmpFactor[964] = {
    0x0000u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u,
    0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u,
    0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u,
    0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u,
    0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u, 0x0001u,
    0x0001u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u,
    0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u,
    0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u, 0x0002u,
    0x0002u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u,
    0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u, 0x0003u,
    0x0003u, 0x0003u, 0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0004u,
    0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0004u, 0x0005u, 0x0005u, 0x0005u,
    0x0005u, 0x0005u, 0x0005u, 0x0005u, 0x0005u, 0x0005u, 0x0005u, 0x0005u, 0x0005u, 0x0005u, 0x0005u, 0x0005u,
    0x0005u, 0x0006u, 0x0006u, 0x0006u, 0x0006u, 0x0006u, 0x0006u, 0x0006u, 0x0006u, 0x0006u, 0x0006u, 0x0006u,
    0x0006u, 0x0006u, 0x0007u, 0x0007u, 0x0007u, 0x0007u, 0x0007u, 0x0007u, 0x0007u, 0x0007u, 0x0007u, 0x0007u,
    0x0007u, 0x0007u, 0x0008u, 0x0008u, 0x0008u, 0x0008u, 0x0008u, 0x0008u, 0x0008u, 0x0008u, 0x0008u, 0x0008u,
    0x0009u, 0x0009u, 0x0009u, 0x0009u, 0x0009u, 0x0009u, 0x0009u, 0x0009u, 0x0009u, 0x000Au, 0x000Au, 0x000Au,
    0x000Au, 0x000Au, 0x000Au, 0x000Au, 0x000Au, 0x000Bu, 0x000Bu, 0x000Bu, 0x000Bu, 0x000Bu, 0x000Bu, 0x000Bu,
    0x000Bu, 0x000Cu, 0x000Cu, 0x000Cu, 0x000Cu, 0x000Cu, 0x000Cu, 0x000Cu, 0x000Du, 0x000Du, 0x000Du, 0x000Du,
    0x000Du, 0x000Du, 0x000Eu, 0x000Eu, 0x000Eu, 0x000Eu, 0x000Eu, 0x000Eu, 0x000Fu, 0x000Fu, 0x000Fu, 0x000Fu,
    0x000Fu, 0x000Fu, 0x0010u, 0x0010u, 0x0010u, 0x0010u, 0x0010u, 0x0011u, 0x0011u, 0x0011u, 0x0011u, 0x0011u,
    0x0012u, 0x0012u, 0x0012u, 0x0012u, 0x0012u, 0x0013u, 0x0013u, 0x0013u, 0x0013u, 0x0014u, 0x0014u, 0x0014u,
    0x0014u, 0x0014u, 0x0015u, 0x0015u, 0x0015u, 0x0015u, 0x0016u, 0x0016u, 0x0016u, 0x0016u, 0x0017u, 0x0017u,
    0x0017u, 0x0018u, 0x0018u, 0x0018u, 0x0018u, 0x0019u, 0x0019u, 0x0019u, 0x001Au, 0x001Au, 0x001Au, 0x001Bu,
    0x001Bu, 0x001Bu, 0x001Bu, 0x001Cu, 0x001Cu, 0x001Cu, 0x001Du, 0x001Du, 0x001Du, 0x001Eu, 0x001Eu, 0x001Fu,
    0x001Fu, 0x001Fu, 0x0020u, 0x0020u, 0x0020u, 0x0021u, 0x0021u, 0x0022u, 0x0022u, 0x0022u, 0x0023u, 0x0023u,
    0x0024u, 0x0024u, 0x0024u, 0x0025u, 0x0025u, 0x0026u, 0x0026u, 0x0027u, 0x0027u, 0x0027u, 0x0028u, 0x0028u,
    0x0029u, 0x0029u, 0x002Au, 0x002Au, 0x002Bu, 0x002Bu, 0x002Cu, 0x002Cu, 0x002Du, 0x002Du, 0x002Eu, 0x002Eu,
    0x002Fu, 0x0030u, 0x0030u, 0x0031u, 0x0031u, 0x0032u, 0x0032u, 0x0033u, 0x0034u, 0x0034u, 0x0035u, 0x0035u,
    0x0036u, 0x0037u, 0x0037u, 0x0038u, 0x0039u, 0x0039u, 0x003Au, 0x003Bu, 0x003Bu, 0x003Cu, 0x003Du, 0x003Du,
    0x003Eu, 0x003Fu, 0x0040u, 0x0040u, 0x0041u, 0x0042u, 0x0043u, 0x0043u, 0x0044u, 0x0045u, 0x0046u, 0x0047u,
    0x0047u, 0x0048u, 0x0049u, 0x004Au, 0x004Bu, 0x004Cu, 0x004Cu, 0x004Du, 0x004Eu, 0x004Fu, 0x0050u, 0x0051u,
    0x0052u, 0x0053u, 0x0054u, 0x0055u, 0x0056u, 0x0057u, 0x0058u, 0x0059u, 0x005Au, 0x005Bu, 0x005Cu, 0x005Du,
    0x005Eu, 0x005Fu, 0x0060u, 0x0062u, 0x0063u, 0x0064u, 0x0065u, 0x0066u, 0x0067u, 0x0069u, 0x006Au, 0x006Bu,
    0x006Cu, 0x006Eu, 0x006Fu, 0x0070u, 0x0071u, 0x0073u, 0x0074u, 0x0075u, 0x0077u, 0x0078u, 0x007Au, 0x007Bu,
    0x007Cu, 0x007Eu, 0x007Fu, 0x0081u, 0x0082u, 0x0084u, 0x0085u, 0x0087u, 0x0088u, 0x008Au, 0x008Cu, 0x008Du,
    0x008Fu, 0x0091u, 0x0092u, 0x0094u, 0x0096u, 0x0097u, 0x0099u, 0x009Bu, 0x009Du, 0x009Fu, 0x00A0u, 0x00A2u,
    0x00A4u, 0x00A6u, 0x00A8u, 0x00AAu, 0x00ACu, 0x00AEu, 0x00B0u, 0x00B2u, 0x00B4u, 0x00B6u, 0x00B8u, 0x00BAu,
    0x00BDu, 0x00BFu, 0x00C1u, 0x00C3u, 0x00C5u, 0x00C8u, 0x00CAu, 0x00CCu, 0x00CFu, 0x00D1u, 0x00D4u, 0x00D6u,
    0x00D9u, 0x00DBu, 0x00DEu, 0x00E0u, 0x00E3u, 0x00E5u, 0x00E8u, 0x00EBu, 0x00EDu, 0x00F0u, 0x00F3u, 0x00F6u,
    0x00F9u, 0x00FCu, 0x00FEu, 0x0101u, 0x0104u, 0x0107u, 0x010Au, 0x010Eu, 0x0111u, 0x0114u, 0x0117u, 0x011Au,
    0x011Eu, 0x0121u, 0x0124u, 0x0128u, 0x012Bu, 0x012Fu, 0x0132u, 0x0136u, 0x0139u, 0x013Du, 0x0140u, 0x0144u,
    0x0148u, 0x014Cu, 0x0150u, 0x0154u, 0x0157u, 0x015Bu, 0x015Fu, 0x0164u, 0x0168u, 0x016Cu, 0x0170u, 0x0174u,
    0x0179u, 0x017Du, 0x0181u, 0x0186u, 0x018Au, 0x018Fu, 0x0194u, 0x0198u, 0x019Du, 0x01A2u, 0x01A7u, 0x01ACu,
    0x01B0u, 0x01B6u, 0x01BBu, 0x01C0u, 0x01C5u, 0x01CAu, 0x01CFu, 0x01D5u, 0x01DAu, 0x01E0u, 0x01E5u, 0x01EBu,
    0x01F1u, 0x01F6u, 0x01FCu, 0x0202u, 0x0208u, 0x020Eu, 0x0214u, 0x021Au, 0x0221u, 0x0227u, 0x022Du, 0x0234u,
    0x023Au, 0x0241u, 0x0248u, 0x024Eu, 0x0255u, 0x025Cu, 0x0263u, 0x026Au, 0x0271u, 0x0279u, 0x0280u, 0x0287u,
    0x028Fu, 0x0296u, 0x029Eu, 0x02A6u, 0x02AEu, 0x02B6u, 0x02BEu, 0x02C6u, 0x02CEu, 0x02D6u, 0x02DFu, 0x02E7u,
    0x02F0u, 0x02F9u, 0x0301u, 0x030Au, 0x0313u, 0x031Du, 0x0326u, 0x032Fu, 0x0339u, 0x0342u, 0x034Cu, 0x0356u,
    0x035Fu, 0x0369u, 0x0374u, 0x037Eu, 0x0388u, 0x0393u, 0x039Du, 0x03A8u, 0x03B3u, 0x03BEu, 0x03C9u, 0x03D4u,
    0x03DFu, 0x03EBu, 0x03F7u, 0x0402u, 0x040Eu, 0x041Au, 0x0426u, 0x0433u, 0x043Fu, 0x044Cu, 0x0458u, 0x0465u,
    0x0472u, 0x0480u, 0x048Du, 0x049Au, 0x04A8u, 0x04B6u, 0x04C4u, 0x04D2u, 0x04E0u, 0x04EFu, 0x04FDu, 0x050Cu,
    0x051Bu, 0x052Au, 0x053Au, 0x0549u, 0x0559u, 0x0569u, 0x0579u, 0x0589u, 0x0599u, 0x05AAu, 0x05BBu, 0x05CCu,
    0x05DDu, 0x05EEu, 0x0600u, 0x0612u, 0x0624u, 0x0636u, 0x0648u, 0x065Bu, 0x066Eu, 0x0681u, 0x0694u, 0x06A8u,
    0x06BBu, 0x06CFu, 0x06E3u, 0x06F8u, 0x070Du, 0x0721u, 0x0737u, 0x074Cu, 0x0762u, 0x0777u, 0x078Eu, 0x07A4u,
    0x07BBu, 0x07D2u, 0x07E9u, 0x0800u, 0x0818u, 0x0830u, 0x0848u, 0x0861u, 0x087Au, 0x0893u, 0x08ACu, 0x08C6u,
    0x08E0u, 0x08FAu, 0x0915u, 0x0930u, 0x094Bu, 0x0967u, 0x0982u, 0x099Fu, 0x09BBu, 0x09D8u, 0x09F5u, 0x0A13u,
    0x0A31u, 0x0A4Fu, 0x0A6Du, 0x0A8Cu, 0x0AABu, 0x0ACBu, 0x0AEBu, 0x0B0Cu, 0x0B2Cu, 0x0B4Du, 0x0B6Fu, 0x0B91u,
    0x0BB3u, 0x0BD6u, 0x0BF9u, 0x0C1Cu, 0x0C40u, 0x0C65u, 0x0C89u, 0x0CAEu, 0x0CD4u, 0x0CFAu, 0x0D21u, 0x0D48u,
    0x0D6Fu, 0x0D97u, 0x0DBFu, 0x0DE8u, 0x0E11u, 0x0E3Bu, 0x0E65u, 0x0E90u, 0x0EBBu, 0x0EE6u, 0x0F13u, 0x0F3Fu,
    0x0F6Cu, 0x0F9Au, 0x0FC8u, 0x0FF7u, 0x1027u, 0x1056u, 0x1087u, 0x10B8u, 0x10E9u, 0x111Cu, 0x114Eu, 0x1182u,
    0x11B5u, 0x11EAu, 0x121Fu, 0x1255u, 0x128Bu, 0x12C2u, 0x12FAu, 0x1332u, 0x136Bu, 0x13A4u, 0x13DFu, 0x141Au,
    0x1455u, 0x1491u, 0x14CEu, 0x150Cu, 0x154Bu, 0x158Au, 0x15CAu, 0x160Au, 0x164Bu, 0x168Eu, 0x16D0u, 0x1714u,
    0x1758u, 0x179Eu, 0x17E4u, 0x182Au, 0x1872u, 0x18BBu, 0x1904u, 0x194Eu, 0x1999u, 0x19E5u, 0x1A32u, 0x1A7Fu,
    0x1ACEu, 0x1B1Du, 0x1B6Eu, 0x1BBFu, 0x1C11u, 0x1C65u, 0x1CB9u, 0x1D0Eu, 0x1D64u, 0x1DBBu, 0x1E13u, 0x1E6Cu,
    0x1EC7u, 0x1F22u, 0x1F7Eu, 0x1FDCu, 0x203Au, 0x209Au, 0x20FAu, 0x215Cu, 0x21BFu, 0x2223u, 0x2288u, 0x22EEu,
    0x2356u, 0x23BFu, 0x2429u, 0x2494u, 0x2500u, 0x256Eu, 0x25DDu, 0x264Du, 0x26BFu, 0x2732u, 0x27A6u, 0x281Bu,
    0x2892u, 0x290Bu, 0x2984u, 0x29FFu, 0x2A7Cu, 0x2AFAu, 0x2B79u, 0x2BFAu, 0x2C7Cu, 0x2D00u, 0x2D86u, 0x2E0Du,
    0x2E95u, 0x2F1Fu, 0x2FABu, 0x3038u, 0x30C7u, 0x3158u, 0x31EAu, 0x327Eu, 0x3314u, 0x33ABu, 0x3444u, 0x34DFu,
    0x357Cu, 0x361Au, 0x36BBu, 0x375Du, 0x3801u, 0x38A7u, 0x394Fu, 0x39F9u, 0x3AA5u, 0x3B53u, 0x3C03u, 0x3CB5u,
    0x3D68u, 0x3E1Fu, 0x3ED7u, 0x3F91u, 0x404Du, 0x410Cu, 0x41CDu, 0x4290u, 0x4355u, 0x441Du, 0x44E7u, 0x45B3u,
    0x4682u, 0x4753u, 0x4826u, 0x48FCu, 0x49D4u, 0x4AAFu, 0x4B8Du, 0x4C6Du, 0x4D4Fu, 0x4E34u, 0x4F1Cu, 0x5007u,
    0x50F4u, 0x51E4u, 0x52D7u, 0x53CCu, 0x54C5u, 0x55C0u, 0x56BEu, 0x57BFu, 0x58C3u, 0x59CAu, 0x5AD5u, 0x5BE2u,
    0x5CF2u, 0x5E06u, 0x5F1Cu, 0x6036u, 0x6154u, 0x6274u, 0x6398u, 0x64BFu, 0x65EAu, 0x6718u, 0x684Au, 0x697Fu,
    0x6AB7u, 0x6BF4u, 0x6D34u, 0x6E78u, 0x6FBFu, 0x710Au, 0x7259u, 0x73ACu, 0x7503u, 0x765Eu, 0x77BDu, 0x7920u,
    0x7A87u, 0x7BF2u, 0x7D62u, 0x7ED5u, 0x804Du, 0x81CAu, 0x834Au, 0x84D0u, 0x8659u, 0x87E8u, 0x897Au, 0x8B12u,
    0x8CAEu, 0x8E4Fu, 0x8FF5u, 0x91A0u, 0x9350u, 0x9504u, 0x96BEu, 0x987Du, 0x9A41u, 0x9C0Au, 0x9DD9u, 0x9FADu,
    0xA186u, 0xA365u, 0xA549u, 0xA733u, 0xA923u, 0xAB18u, 0xAD13u, 0xAF14u, 0xB11Bu, 0xB328u, 0xB53Bu, 0xB755u,
    0xB974u, 0xBB9Au, 0xBDC6u, 0xBFF9u, 0xC232u, 0xC471u, 0xC6B8u, 0xC905u, 0xCB59u, 0xCDB3u, 0xD015u, 0xD27Eu,
    0xD4EEu, 0xD765u, 0xD9E4u, 0xDC6Au, 0xDEF7u, 0xE18Cu, 0xE429u, 0xE6CDu, 0xE979u, 0xEC2Du, 0xEEE9u, 0xF1ADu,
    0xF47Au, 0xF74Fu, 0xFA2Cu, 0xFD11u
};

/*
 * DBToAmpFactor (NT 5.1 decibels.c)
 * Converts lDB (in 1/100 dB) into a 16-bit linear amplification factor.
 * Values >= 0 return 0xFFFF (DirectSound does not amplify above 0 dB).
 */
WASM_EXPORT DWORD ds_db_to_amp_factor(LONG lDB) {
    if (0 <= lDB) {
        return 0x0000FFFFu;
    }
    lDB = (lDB + 5) / 10;
    if (lDB > -1) {
        lDB = -1;
    }
    if (lDB < -964) {
        lDB = -964;
    }
    lDB += 964;
    return (DWORD)tblDBTenthsToAmpFactor[lDB];
}

/*
 * AmpFactorToDB (NT 5.1 decibels.c)
 * Converts a linear amplification factor into 1/100 dB units.
 */
WASM_EXPORT LONG ds_amp_factor_to_db(DWORD dwFactor) {
    int i;
    int iMax = (int)(sizeof(tblDBTenthsToAmpFactor) / sizeof(tblDBTenthsToAmpFactor[0])) - 1;
    if ((LONG)dwFactor < 0) {
        return DSBVOLUME_MIN;
    }
    if (dwFactor < 0x0000FFFFu) {
        for (i = 0; i <= iMax - 1; i++) {
            if (dwFactor <= (DWORD)tblDBTenthsToAmpFactor[i]) {
                break;
            }
        }
        return (i - 964) * 10;
    }
    return 0;
}

/* ---- Volume/Pan helpers (NT 5.1 misc.c) ---- */

WASM_EXPORT void ds_volume_pan_to_attenuation(LONG lVolume, LONG lPan, LONG *plLeft, LONG *plRight) {
    LONG lLeft;
    LONG lRight;
    if (lPan >= 0) {
        lLeft = lVolume - lPan;
        lRight = lVolume;
    } else {
        lLeft = lVolume;
        lRight = lVolume + lPan;
    }
    if (plLeft) {
        *plLeft = lLeft;
    }
    if (plRight) {
        *plRight = lRight;
    }
}

WASM_EXPORT void ds_attenuation_to_volume_pan(LONG lLeft, LONG lRight, LONG *plVolume, LONG *plPan) {
    LONG lVolume;
    LONG lPan;
    if (lLeft >= lRight) {
        lVolume = lLeft;
        lPan = lRight - lVolume;
    } else {
        lVolume = lRight;
        lPan = lVolume - lLeft;
    }
    if (plVolume) {
        *plVolume = lVolume;
    }
    if (plPan) {
        *plPan = lPan;
    }
}

WASM_EXPORT void ds_fill_volume_pan(LONG lVolume, LONG lPan, DS_VOLUMEPAN *pdsvp) {
    LONG lLeft;
    LONG lRight;
    if (!pdsvp) {
        return;
    }
    lVolume = BETWEEN(lVolume, DSBVOLUME_MIN, DSBVOLUME_MAX);
    lPan = BETWEEN(lPan, DSBPAN_LEFT, DSBPAN_RIGHT);

    ds_volume_pan_to_attenuation(lVolume, lPan, &lLeft, &lRight);

    pdsvp->lVolume = lVolume;
    pdsvp->lPan = lPan;
    pdsvp->dwTotalLeftAmpFactor = ds_db_to_amp_factor(lLeft);
    pdsvp->dwTotalRightAmpFactor = ds_db_to_amp_factor(lRight);
    pdsvp->dwVolAmpFactor = ds_db_to_amp_factor(pdsvp->lVolume);

    if (pdsvp->lPan >= 0) {
        pdsvp->dwPanLeftAmpFactor = ds_db_to_amp_factor(-pdsvp->lPan);
        pdsvp->dwPanRightAmpFactor = ds_db_to_amp_factor(0);
    } else {
        pdsvp->dwPanLeftAmpFactor = ds_db_to_amp_factor(0);
        pdsvp->dwPanRightAmpFactor = ds_db_to_amp_factor(pdsvp->lPan);
    }
}

WASM_EXPORT int32_t ds_count_bits(DWORD dword) {
    int32_t bitCount = 0;
    if (dword) {
        do {
            ++bitCount;
        } while ((dword &= (dword - 1u)) != 0u);
    }
    return bitCount;
}

WASM_EXPORT DWORD ds_pad_cursor(DWORD dwPosition, DWORD cbBuffer, const DS_WAVEFORMATEX *pwfx, LONG lPadMs) {
    if (!pwfx || cbBuffer == 0 || pwfx->nBlockAlign == 0) {
        return 0;
    }
    uint64_t padFrames = ((uint64_t)pwfx->nSamplesPerSec * (uint64_t)(lPadMs >= 0 ? lPadMs : 0) + 500u) / 1000u;
    uint64_t padBytes = padFrames * (uint64_t)pwfx->nBlockAlign;
    return (DWORD)(((uint64_t)dwPosition + padBytes) % (uint64_t)cbBuffer);
}

/* ---- Freestanding float math helpers for 3D attenuation ---- */

static float ds_sqrtf(float x) {
    float r;
    int i;
    if (x <= 0.0f) {
        return 0.0f;
    }
    /* Newton-Raphson seeded via IEEE-754 bit hack */
    union { float f; uint32_t u; } v;
    v.f = x;
    v.u = 0x5f375a86u - (v.u >> 1);
    r = v.f;
    for (i = 0; i < 4; i++) {
        r = r * (1.5f - 0.5f * x * r * r);
    }
    return x * r;
}

static float ds_log2f(float x) {
    /* Range-reduced log2(x) for x > 0 using atanh series on (m-1)/(m+1). */
    union { float f; uint32_t u; } v;
    int exp2;
    float m, t, t2, sum;
    if (x <= 0.0f) {
        return -126.0f;
    }
    v.f = x;
    exp2 = (int)((v.u >> 23) & 0xFFu) - 127;
    v.u = (v.u & 0x007FFFFFu) | 0x3F800000u;
    m = v.f;
    if (m > 1.41421356f) {
        m *= 0.5f;
        exp2 += 1;
    }
    t = (m - 1.0f) / (m + 1.0f);
    t2 = t * t;
    sum = t * (2.0f + t2 * (0.66666667f + t2 * (0.4f + t2 * (0.28571429f + t2 * 0.22222222f))));
    /* 1 / ln(2) = 1.4426950408889634 */
    return (float)exp2 + sum * 1.44269504f;
}

static float ds_log10f(float x) {
    /* log10(2) = 0.30102999566398 */
    return ds_log2f(x) * 0.30102999566398f;
}

static float ds_cos_deg_approx(DWORD deg) {
    /* Cosine for integer angle in [0, 360] using symmetry + Taylor polynomial. */
    float a = (float)(deg % 360u);
    float sign = 1.0f;
    float rad, r2;
    if (a > 180.0f) {
        a = 360.0f - a;
    }
    if (a > 90.0f) {
        a = 180.0f - a;
        sign = -1.0f;
    }
    rad = a * 0.0174532925f;
    r2 = rad * rad;
    return sign * (1.0f - r2 * (0.5f - r2 * (0.041666667f - r2 * 0.001388889f)));
}

static float ds_dot3(DS_VEC3 a, DS_VEC3 b) {
    return a.x * b.x + a.y * b.y + a.z * b.z;
}

static DS_VEC3 ds_sub3(DS_VEC3 a, DS_VEC3 b) {
    DS_VEC3 r;
    r.x = a.x - b.x;
    r.y = a.y - b.y;
    r.z = a.z - b.z;
    return r;
}

static DS_VEC3 ds_cross3(DS_VEC3 a, DS_VEC3 b) {
    DS_VEC3 r;
    r.x = a.y * b.z - a.z * b.y;
    r.y = a.z * b.x - a.x * b.z;
    r.z = a.x * b.y - a.y * b.x;
    return r;
}

static float ds_len3(DS_VEC3 v) {
    return ds_sqrtf(v.x * v.x + v.y * v.y + v.z * v.z);
}

static DS_VEC3 ds_norm3(DS_VEC3 v) {
    float l = ds_len3(v);
    DS_VEC3 r = { 0.0f, 0.0f, 0.0f };
    if (l > 1e-7f) {
        float inv = 1.0f / l;
        r.x = v.x * inv;
        r.y = v.y * inv;
        r.z = v.z * inv;
    }
    return r;
}

/* ---- Validation routines (NT 5.1 dsvalid.c) ---- */

WASM_EXPORT BOOL ds_is_valid_pcm_wfx(const DS_WAVEFORMATEX *pwfx) {
    DWORD dwAvgBytes;
    if (!pwfx) {
        return FALSE;
    }
    if (pwfx->wFormatTag != WAVE_FORMAT_PCM) {
        return FALSE;
    }
    if (pwfx->nChannels != 1 && pwfx->nChannels != 2) {
        return FALSE;
    }
    if (pwfx->wBitsPerSample != 8 && pwfx->wBitsPerSample != 16) {
        return FALSE;
    }
    if (pwfx->nSamplesPerSec < DSBFREQUENCY_MIN || pwfx->nSamplesPerSec > DSBFREQUENCY_MAX) {
        return FALSE;
    }
    if (pwfx->nBlockAlign != (WORD)((pwfx->wBitsPerSample / 8u) * pwfx->nChannels)) {
        return FALSE;
    }
    dwAvgBytes = pwfx->nSamplesPerSec * (DWORD)pwfx->nBlockAlign;
    if (pwfx->nAvgBytesPerSec > dwAvgBytes + (dwAvgBytes / 20u) ||
        pwfx->nAvgBytesPerSec < dwAvgBytes - (dwAvgBytes / 20u)) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOL ds_is_valid_extensible_wfx(const DS_WAVEFORMATEXTENSIBLE *pwfx) {
    DWORD dwAvgBytes;
    if (!pwfx) {
        return FALSE;
    }
    if (pwfx->Format.wFormatTag != WAVE_FORMAT_EXTENSIBLE) {
        return FALSE;
    }
    if (pwfx->Format.cbSize < (WORD)(sizeof(DS_WAVEFORMATEXTENSIBLE) - sizeof(DS_WAVEFORMATEX))) {
        return FALSE;
    }
    if (pwfx->Format.nChannels == 0) {
        return FALSE;
    }
    if (pwfx->Format.wBitsPerSample != 8  && pwfx->Format.wBitsPerSample != 16 &&
        pwfx->Format.wBitsPerSample != 24 && pwfx->Format.wBitsPerSample != 32) {
        return FALSE;
    }
    if (pwfx->Format.nSamplesPerSec < DSBFREQUENCY_MIN || pwfx->Format.nSamplesPerSec > DSBFREQUENCY_MAX) {
        return FALSE;
    }
    if (pwfx->Format.nBlockAlign != (WORD)((pwfx->Format.wBitsPerSample / 8u) * pwfx->Format.nChannels)) {
        return FALSE;
    }
    if (pwfx->wValidBitsPerSample > pwfx->Format.wBitsPerSample) {
        return FALSE;
    }
    dwAvgBytes = pwfx->Format.nSamplesPerSec * (DWORD)pwfx->Format.nBlockAlign;
    if (pwfx->Format.nAvgBytesPerSec > dwAvgBytes + (dwAvgBytes / 20u) ||
        pwfx->Format.nAvgBytesPerSec < dwAvgBytes - (dwAvgBytes / 20u)) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT BOOL ds_is_valid_wfx(const DS_WAVEFORMATEX *pwfx) {
    if (!pwfx) {
        return FALSE;
    }
    switch (pwfx->wFormatTag) {
        case WAVE_FORMAT_PCM:
            return ds_is_valid_pcm_wfx(pwfx);
        case WAVE_FORMAT_EXTENSIBLE:
            return ds_is_valid_extensible_wfx((const DS_WAVEFORMATEXTENSIBLE *)pwfx);
        default:
            return TRUE;
    }
}

WASM_EXPORT BOOL ds_is_valid_buffer_flags(DWORD dwFlags, DWORD dwValidFlags) {
    if ((dwFlags & ~dwValidFlags) != 0u) {
        return FALSE;
    }
    if ((dwFlags & DSBCAPS_LOCSOFTWARE) && (dwFlags & DSBCAPS_LOCHARDWARE)) {
        return FALSE;
    }
    if ((dwFlags & DSBCAPS_LOCDEFER) && (dwFlags & DSBCAPS_LOCMASK)) {
        return FALSE;
    }
    if ((dwFlags & DSBCAPS_MUTE3DATMAXDISTANCE) && !(dwFlags & DSBCAPS_CTRL3D)) {
        return FALSE;
    }
    if ((dwFlags & DSBCAPS_STATIC) && (dwFlags & DSBCAPS_CTRLFX)) {
        return FALSE;
    }
    if (dwFlags & DSBCAPS_PRIMARYBUFFER) {
        if (dwFlags & (DSBCAPS_CTRLFREQUENCY | DSBCAPS_CTRLPOSITIONNOTIFY |
                       DSBCAPS_GLOBALFOCUS | DSBCAPS_STATIC | DSBCAPS_CTRLFX)) {
            return FALSE;
        }
    }
    return TRUE;
}

WASM_EXPORT BOOL ds_is_valid_cone_angles(DWORD dwInside, DWORD dwOutside) {
    if (dwOutside < dwInside) {
        return FALSE;
    }
    if (dwInside > 360u || dwOutside > 360u) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT HRESULT ds_validate_buffer_desc(DWORD nVersion, const DS_BUFFERDESC *pdsbd, const DS_WAVEFORMATEX *pwfx) {
    if (!pdsbd) {
        return DSERR_INVALIDPARAM;
    }
    if (pdsbd->dwSize != sizeof(DS_BUFFERDESC)) {
        return DSERR_INVALIDPARAM;
    }
    if (pdsbd->dwReserved != 0u) {
        return DSERR_INVALIDPARAM;
    }
    if ((pdsbd->dwFlags & DSBCAPS_CTRLFX) && (pdsbd->dwFlags & DSBCAPS_CTRLFREQUENCY)) {
        return DSERR_INVALIDPARAM;
    }
    if (!ds_is_valid_buffer_flags(pdsbd->dwFlags, DSBCAPS_VALIDFLAGS)) {
        return DSERR_INVALIDPARAM;
    }
    if (nVersion < DSVERSION_DX7 && (pdsbd->dwFlags & DSBCAPS_LOCDEFER)) {
        return DSERR_INVALIDPARAM;
    }
    if (nVersion < DSVERSION_DX8 && (pdsbd->dwFlags & DSBCAPS_CTRLFX)) {
        return DSERR_DS8_REQUIRED;
    }

    if (pdsbd->dwFlags & DSBCAPS_PRIMARYBUFFER) {
        if (pdsbd->dwBufferBytes != 0u || pwfx != NULL || !ds_is_null_guid(&pdsbd->guid3DAlgorithm)) {
            return DSERR_INVALIDPARAM;
        }
        return DS_OK;
    }

    if (!pwfx || !ds_is_valid_wfx(pwfx)) {
        return DSERR_INVALIDPARAM;
    }
    if (pdsbd->dwBufferBytes < DSBSIZE_MIN || pdsbd->dwBufferBytes > DSBSIZE_MAX) {
        return DSERR_INVALIDPARAM;
    }
    if (pdsbd->dwFlags & DSBCAPS_CTRLFX) {
        DWORD minFxBytes = (DSBSIZE_FX_MIN * pwfx->nAvgBytesPerSec) / 1000u;
        if (pdsbd->dwBufferBytes < minFxBytes) {
            return DSERR_BUFFERTOOSMALL;
        }
        if (pwfx->wFormatTag != WAVE_FORMAT_PCM ||
            (pwfx->nChannels != 1 && pwfx->nChannels != 2) ||
            (pwfx->wBitsPerSample != 8 && pwfx->wBitsPerSample != 16)) {
            return DSERR_INVALIDPARAM;
        }
    }
    if (!ds_is_null_guid(&pdsbd->guid3DAlgorithm) && !(pdsbd->dwFlags & DSBCAPS_CTRL3D)) {
        return DSERR_INVALIDPARAM;
    }
    if (pdsbd->dwFlags & DSBCAPS_CTRL3D) {
        if (pwfx->nChannels > 2) {
            return DSERR_INVALIDPARAM;
        }
        if (nVersion >= DSVERSION_DX8 &&
            (pwfx->nChannels != 1 || (pdsbd->dwFlags & DSBCAPS_CTRLPAN))) {
            return DSERR_INVALIDPARAM;
        }
    }
    return DS_OK;
}

/* ---- Static pools ---- */

#define DS_MAX_OBJECTS      8u
#define DS_MAX_BUFFERS      16u
#define DS_MAX_BUFFER_BYTES 16384u
#define DS_SCRATCH_BYTES    8192u

typedef struct _DS_BUFFER_SLOT {
    BOOL            in_use;
    ULONG           ref_count;
    DWORD           owner_ds;       /* 1-based object handle */
    DWORD           flags;
    DWORD           buffer_bytes;
    DS_WAVEFORMATEX wfx;
    DWORD           play_cursor;
    DWORD           write_cursor;
    DWORD           phase_frac;     /* 16.16 fractional sample phase for mixing */
    DWORD           status;
    DWORD           frequency;
    LONG            volume;         /* DSBVOLUME_MIN..DSBVOLUME_MAX */
    LONG            pan;            /* DSBPAN_LEFT..DSBPAN_RIGHT */
    DS_VOLUMEPAN    volpan;
    BOOL            mute_3d;
    BOOL            locked;
    DWORD           lock_offset;
    DWORD           lock_bytes;
    DWORD           lock_bytes1;
    DWORD           lock_bytes2;
    DWORD           lock_flags;
    BOOL            is_duplicate;
    DWORD           storage_slot;   /* index into g_audio_pool */
    DS_3DBUFFER     params_3d;
} DS_BUFFER_SLOT;

typedef struct _DS_OBJECT_SLOT {
    BOOL          in_use;
    ULONG         ref_count;
    DWORD         version;
    DWORD         coop_level;
    DWORD         speaker_config;
    DWORD         primary_buf;    /* 1-based buffer handle or 0 */
    DS_3DLISTENER listener;
} DS_OBJECT_SLOT;

static DS_OBJECT_SLOT g_objects[DS_MAX_OBJECTS];
static DS_BUFFER_SLOT g_buffers[DS_MAX_BUFFERS];
static BYTE           g_audio_pool[DS_MAX_BUFFERS][DS_MAX_BUFFER_BYTES];
static BYTE           g_scratch[DS_SCRATCH_BYTES];

/* ---- Scratch helpers for JS wasm callers ---- */

WASM_EXPORT BYTE *ds_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD ds_get_scratch_size(void) {
    return DS_SCRATCH_BYTES;
}

WASM_EXPORT DWORD ds_get_max_buffer_bytes(void) {
    return DS_MAX_BUFFER_BYTES;
}

/* ---- Internal lookup / initialization ---- */

static DS_OBJECT_SLOT *ds_get_obj(DWORD handle) {
    if (handle == 0 || handle > DS_MAX_OBJECTS) {
        return NULL;
    }
    if (!g_objects[handle - 1].in_use) {
        return NULL;
    }
    return &g_objects[handle - 1];
}

static DS_BUFFER_SLOT *ds_get_buf(DWORD handle) {
    if (handle == 0 || handle > DS_MAX_BUFFERS) {
        return NULL;
    }
    if (!g_buffers[handle - 1].in_use) {
        return NULL;
    }
    return &g_buffers[handle - 1];
}

static void ds_init_default_listener(DS_3DLISTENER *l) {
    ds_zero(l, sizeof(*l));
    l->orient_front.x = 0.0f;
    l->orient_front.y = 0.0f;
    l->orient_front.z = 1.0f;
    l->orient_top.x = 0.0f;
    l->orient_top.y = 1.0f;
    l->orient_top.z = 0.0f;
    l->flDistanceFactor = 1.0f;
    l->flRolloffFactor = 1.0f;
    l->flDopplerFactor = 1.0f;
}

static void ds_init_default_3dbuffer(DS_3DBUFFER *b) {
    ds_zero(b, sizeof(*b));
    b->cone_orient.x = 0.0f;
    b->cone_orient.y = 0.0f;
    b->cone_orient.z = 1.0f;
    b->dwInsideConeAngle = 360u;
    b->dwOutsideConeAngle = 360u;
    b->lConeOutsideVolume = DSBVOLUME_MAX;
    b->flMinDistance = 1.0f;
    b->flMaxDistance = 1000000000.0f;
    b->dwMode = DS3DMODE_NORMAL;
}

static void ds_update_buffer_attenuation(DS_BUFFER_SLOT *buf) {
    ds_fill_volume_pan(buf->volume, buf->pan, &buf->volpan);
}

WASM_EXPORT void ds_reset_all(void) {
    ds_zero(g_objects, sizeof(g_objects));
    ds_zero(g_buffers, sizeof(g_buffers));
}

/* ---- DirectSound object lifecycle ---- */

WASM_EXPORT HRESULT ds_create(DWORD nVersion, DWORD *pOutHandle) {
    DWORD i;
    if (!pOutHandle) {
        return DSERR_INVALIDPARAM;
    }
    *pOutHandle = 0;
    for (i = 0; i < DS_MAX_OBJECTS; i++) {
        if (!g_objects[i].in_use) {
            DS_OBJECT_SLOT *obj = &g_objects[i];
            ds_zero(obj, sizeof(*obj));
            obj->in_use = TRUE;
            obj->ref_count = 1u;
            obj->version = (nVersion == 0u) ? DSVERSION_DX8 : nVersion;
            obj->coop_level = DSSCL_NORMAL;
            obj->speaker_config = DSSPEAKER_COMBINED(DSSPEAKER_STEREO, DSSPEAKER_GEOMETRY_WIDE);
            obj->primary_buf = 0;
            ds_init_default_listener(&obj->listener);
            *pOutHandle = i + 1u;
            return DS_OK;
        }
    }
    return DSERR_OUTOFMEMORY;
}

WASM_EXPORT ULONG ds_addref(DWORD dsHandle) {
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    if (!obj) {
        return 0;
    }
    return ++obj->ref_count;
}

WASM_EXPORT ULONG ds_release(DWORD dsHandle) {
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    DWORD i;
    if (!obj) {
        return 0;
    }
    if (obj->ref_count > 1u) {
        return --obj->ref_count;
    }
    /* Release owned buffers */
    for (i = 0; i < DS_MAX_BUFFERS; i++) {
        if (g_buffers[i].in_use && g_buffers[i].owner_ds == dsHandle) {
            ds_zero(&g_buffers[i], sizeof(g_buffers[i]));
        }
    }
    ds_zero(obj, sizeof(*obj));
    return 0;
}

WASM_EXPORT HRESULT ds_set_cooperative_level(DWORD dsHandle, DWORD dwLevel) {
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    if (!obj) {
        return DSERR_UNINITIALIZED;
    }
    if (dwLevel < DSSCL_NORMAL || dwLevel > DSSCL_WRITEPRIMARY) {
        return DSERR_INVALIDPARAM;
    }
    obj->coop_level = dwLevel;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_get_cooperative_level(DWORD dsHandle, DWORD *pOutLevel) {
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    if (!obj) {
        return DSERR_UNINITIALIZED;
    }
    if (!pOutLevel) {
        return DSERR_INVALIDPARAM;
    }
    *pOutLevel = obj->coop_level;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_get_speaker_config(DWORD dsHandle, DWORD *pOutConfig) {
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    if (!obj) {
        return DSERR_UNINITIALIZED;
    }
    if (!pOutConfig) {
        return DSERR_INVALIDPARAM;
    }
    *pOutConfig = obj->speaker_config;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_set_speaker_config(DWORD dsHandle, DWORD dwConfig) {
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    BYTE baseCfg;
    if (!obj) {
        return DSERR_UNINITIALIZED;
    }
    baseCfg = DSSPEAKER_CONFIG(dwConfig);
    if (baseCfg > DSSPEAKER_7POINT1) {
        return DSERR_INVALIDPARAM;
    }
    obj->speaker_config = dwConfig;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_compact(DWORD dsHandle) {
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    if (!obj) {
        return DSERR_UNINITIALIZED;
    }
    if (obj->coop_level < DSSCL_PRIORITY) {
        return DSERR_PRIOLEVELNEEDED;
    }
    return DS_OK;
}

WASM_EXPORT HRESULT ds_get_caps(DWORD dsHandle, DS_DSCAPS *pCaps) {
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    if (!obj) {
        return DSERR_UNINITIALIZED;
    }
    if (!pCaps || pCaps->dwSize != sizeof(DS_DSCAPS)) {
        return DSERR_INVALIDPARAM;
    }
    ds_zero(pCaps, sizeof(*pCaps));
    pCaps->dwSize = sizeof(DS_DSCAPS);
    pCaps->dwFlags = DSCAPS_PRIMARYMONO | DSCAPS_PRIMARYSTEREO |
                     DSCAPS_PRIMARY8BIT | DSCAPS_PRIMARY16BIT |
                     DSCAPS_CONTINUOUSRATE | DSCAPS_EMULDRIVER |
                     DSCAPS_SECONDARYMONO | DSCAPS_SECONDARYSTEREO |
                     DSCAPS_SECONDARY8BIT | DSCAPS_SECONDARY16BIT;
    pCaps->dwMinSecondarySampleRate = DSBFREQUENCY_MIN;
    pCaps->dwMaxSecondarySampleRate = DSBFREQUENCY_MAX;
    pCaps->dwPrimaryBuffers = 1u;
    pCaps->dwPlayCpuOverheadSwBuffers = 1u;
    return DS_OK;
}

/* ---- Buffer lifecycle ---- */

WASM_EXPORT HRESULT ds_create_buffer(
    DWORD dsHandle,
    const DS_BUFFERDESC *pDesc,
    const DS_WAVEFORMATEX *pwfx,
    DWORD *pOutBufHandle)
{
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    HRESULT hr;
    DWORD i;
    DWORD allocBytes;

    if (!obj) {
        return DSERR_UNINITIALIZED;
    }
    if (!pOutBufHandle) {
        return DSERR_INVALIDPARAM;
    }
    *pOutBufHandle = 0;

    hr = ds_validate_buffer_desc(obj->version, pDesc, pwfx);
    if (hr != DS_OK) {
        return hr;
    }

    if (pDesc->dwFlags & DSBCAPS_PRIMARYBUFFER) {
        if (obj->primary_buf != 0) {
            DS_BUFFER_SLOT *prim = ds_get_buf(obj->primary_buf);
            if (prim) {
                prim->ref_count++;
                *pOutBufHandle = obj->primary_buf;
                return DS_OK;
            }
        }
        allocBytes = 4096u;
    } else {
        allocBytes = pDesc->dwBufferBytes;
        if (allocBytes > DS_MAX_BUFFER_BYTES) {
            return DSERR_OUTOFMEMORY;
        }
    }

    for (i = 0; i < DS_MAX_BUFFERS; i++) {
        if (!g_buffers[i].in_use) {
            DS_BUFFER_SLOT *buf = &g_buffers[i];
            ds_zero(buf, sizeof(*buf));
            buf->in_use = TRUE;
            buf->ref_count = 1u;
            buf->owner_ds = dsHandle;
            buf->flags = pDesc->dwFlags | DSBCAPS_LOCSOFTWARE;
            buf->buffer_bytes = allocBytes;
            buf->storage_slot = i;
            buf->status = DSBSTATUS_LOCSOFTWARE;
            buf->volume = DSBVOLUME_MAX;
            buf->pan = DSBPAN_CENTER;
            ds_init_default_3dbuffer(&buf->params_3d);

            if (pDesc->dwFlags & DSBCAPS_PRIMARYBUFFER) {
                /* Default primary format: 22050 Hz, stereo, 8-bit PCM (NT 5.1 default) */
                buf->wfx.wFormatTag = WAVE_FORMAT_PCM;
                buf->wfx.nChannels = 2u;
                buf->wfx.nSamplesPerSec = 22050u;
                buf->wfx.wBitsPerSample = 8u;
                buf->wfx.nBlockAlign = 2u;
                buf->wfx.nAvgBytesPerSec = 44100u;
                buf->wfx.cbSize = 0u;
                obj->primary_buf = i + 1u;
            } else {
                buf->wfx = *pwfx;
            }
            buf->frequency = buf->wfx.nSamplesPerSec;

            /* Silence fill: 0x80 for unsigned 8-bit PCM, 0x00 for 16-bit PCM */
            if (buf->wfx.wBitsPerSample == 8u) {
                DWORD k;
                for (k = 0; k < buf->buffer_bytes; k++) {
                    g_audio_pool[i][k] = 0x80u;
                }
            } else {
                ds_zero(g_audio_pool[i], buf->buffer_bytes);
            }

            ds_update_buffer_attenuation(buf);
            *pOutBufHandle = i + 1u;
            return DS_OK;
        }
    }
    return DSERR_OUTOFMEMORY;
}

WASM_EXPORT HRESULT ds_duplicate_buffer(DWORD dsHandle, DWORD srcBufHandle, DWORD *pOutBufHandle) {
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    DS_BUFFER_SLOT *src = ds_get_buf(srcBufHandle);
    DWORD i;
    if (!obj) {
        return DSERR_UNINITIALIZED;
    }
    if (!src || !pOutBufHandle || src->owner_ds != dsHandle) {
        return DSERR_INVALIDPARAM;
    }
    if (src->flags & DSBCAPS_PRIMARYBUFFER) {
        return DSERR_INVALIDCALL;
    }
    *pOutBufHandle = 0;
    for (i = 0; i < DS_MAX_BUFFERS; i++) {
        if (!g_buffers[i].in_use) {
            DS_BUFFER_SLOT *dst = &g_buffers[i];
            ds_copy(dst, src, sizeof(*dst));
            dst->ref_count = 1u;
            dst->play_cursor = 0;
            dst->write_cursor = 0;
            dst->phase_frac = 0;
            dst->status = DSBSTATUS_LOCSOFTWARE;
            dst->locked = FALSE;
            dst->is_duplicate = TRUE;
            *pOutBufHandle = i + 1u;
            return DS_OK;
        }
    }
    return DSERR_OUTOFMEMORY;
}

WASM_EXPORT ULONG ds_buffer_addref(DWORD bufHandle) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf) {
        return 0;
    }
    return ++buf->ref_count;
}

WASM_EXPORT ULONG ds_buffer_release(DWORD bufHandle) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf) {
        return 0;
    }
    if (buf->ref_count > 1u) {
        return --buf->ref_count;
    }
    if (buf->flags & DSBCAPS_PRIMARYBUFFER) {
        DS_OBJECT_SLOT *obj = ds_get_obj(buf->owner_ds);
        if (obj && obj->primary_buf == bufHandle) {
            obj->primary_buf = 0;
        }
    }
    ds_zero(buf, sizeof(*buf));
    return 0;
}

WASM_EXPORT BYTE *ds_buffer_get_data_ptr(DWORD bufHandle) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf) {
        return NULL;
    }
    return g_audio_pool[buf->storage_slot];
}

/* ---- Format & caps ---- */

WASM_EXPORT HRESULT ds_buffer_get_caps(DWORD bufHandle, DS_DSBCAPS *pCaps) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf || !pCaps || pCaps->dwSize != sizeof(DS_DSBCAPS)) {
        return DSERR_INVALIDPARAM;
    }
    pCaps->dwFlags = buf->flags;
    pCaps->dwBufferBytes = buf->buffer_bytes;
    pCaps->dwUnlockTransferRate = 0;
    pCaps->dwPlayCpuOverhead = 1;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_get_format(DWORD bufHandle, DS_WAVEFORMATEX *pwfxOut) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf || !pwfxOut) {
        return DSERR_INVALIDPARAM;
    }
    *pwfxOut = buf->wfx;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_set_format(DWORD bufHandle, const DS_WAVEFORMATEX *pwfx) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    DS_OBJECT_SLOT *obj;
    if (!buf || !pwfx) {
        return DSERR_INVALIDPARAM;
    }
    if (!(buf->flags & DSBCAPS_PRIMARYBUFFER)) {
        return DSERR_INVALIDCALL;
    }
    obj = ds_get_obj(buf->owner_ds);
    if (!obj || obj->coop_level < DSSCL_PRIORITY) {
        return DSERR_PRIOLEVELNEEDED;
    }
    if (!ds_is_valid_wfx(pwfx)) {
        return DSERR_BADFORMAT;
    }
    buf->wfx = *pwfx;
    buf->frequency = pwfx->nSamplesPerSec;
    return DS_OK;
}

/* ---- Ring buffer Lock / Unlock ---- */

WASM_EXPORT HRESULT ds_buffer_lock(
    DWORD bufHandle,
    DWORD dwOffset,
    DWORD dwBytes,
    DWORD *pPtr1,
    DWORD *pBytes1,
    DWORD *pPtr2,
    DWORD *pBytes2,
    DWORD dwFlags)
{
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    DWORD basePtr;
    DWORD start;
    DWORD len;
    DWORD firstPart;
    DWORD secondPart;

    if (!buf || !pPtr1 || !pBytes1) {
        return DSERR_INVALIDPARAM;
    }
    if ((dwFlags & ~DSBLOCK_VALIDFLAGS) != 0u) {
        return DSERR_INVALIDPARAM;
    }
    if (buf->locked) {
        return DSERR_INVALIDCALL;
    }

    if (dwFlags & DSBLOCK_FROMWRITECURSOR) {
        start = buf->write_cursor;
    } else {
        if (dwOffset >= buf->buffer_bytes) {
            return DSERR_INVALIDPARAM;
        }
        start = dwOffset;
    }

    if (dwFlags & DSBLOCK_ENTIREBUFFER) {
        len = buf->buffer_bytes;
    } else {
        if (dwBytes == 0 || dwBytes > buf->buffer_bytes) {
            return DSERR_INVALIDPARAM;
        }
        len = dwBytes;
    }

    basePtr = (DWORD)(uintptr_t)g_audio_pool[buf->storage_slot];
    if (start + len <= buf->buffer_bytes) {
        firstPart = len;
        secondPart = 0u;
    } else {
        firstPart = buf->buffer_bytes - start;
        secondPart = len - firstPart;
    }

    *pPtr1 = basePtr + start;
    *pBytes1 = firstPart;
    if (pPtr2) {
        *pPtr2 = (secondPart > 0u) ? basePtr : 0u;
    }
    if (pBytes2) {
        *pBytes2 = secondPart;
    }

    buf->locked = TRUE;
    buf->lock_offset = start;
    buf->lock_bytes = len;
    buf->lock_bytes1 = firstPart;
    buf->lock_bytes2 = secondPart;
    buf->lock_flags = dwFlags;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_unlock(
    DWORD bufHandle,
    DWORD ptr1,
    DWORD bytes1,
    DWORD ptr2,
    DWORD bytes2)
{
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    DWORD basePtr;
    if (!buf) {
        return DSERR_INVALIDPARAM;
    }
    if (!buf->locked) {
        return DSERR_INVALIDCALL;
    }
    basePtr = (DWORD)(uintptr_t)g_audio_pool[buf->storage_slot];
    if (ptr1 != basePtr + buf->lock_offset || bytes1 > buf->lock_bytes1) {
        return DSERR_INVALIDPARAM;
    }
    if (bytes2 > 0u) {
        if (ptr2 != basePtr || bytes2 > buf->lock_bytes2) {
            return DSERR_INVALIDPARAM;
        }
    }
    buf->locked = FALSE;
    buf->lock_offset = 0;
    buf->lock_bytes = 0;
    buf->lock_bytes1 = 0;
    buf->lock_bytes2 = 0;
    buf->lock_flags = 0;
    return DS_OK;
}

/* ---- Play / Stop / Status / Position state machine ---- */

WASM_EXPORT HRESULT ds_buffer_play(DWORD bufHandle, DWORD dwReserved1, DWORD dwPriority, DWORD dwFlags) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    (void)dwPriority;
    if (!buf) {
        return DSERR_INVALIDPARAM;
    }
    if (dwReserved1 != 0u || (dwFlags & ~DSBPLAY_VALIDFLAGS) != 0u) {
        return DSERR_INVALIDPARAM;
    }
    if (buf->status & DSBSTATUS_BUFFERLOST) {
        return DSERR_BUFFERLOST;
    }
    buf->status |= DSBSTATUS_PLAYING;
    if ((dwFlags & DSBPLAY_LOOPING) || (buf->flags & DSBCAPS_PRIMARYBUFFER)) {
        buf->status |= DSBSTATUS_LOOPING;
    } else {
        buf->status &= ~DSBSTATUS_LOOPING;
    }
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_stop(DWORD bufHandle) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf) {
        return DSERR_INVALIDPARAM;
    }
    buf->status &= ~(DSBSTATUS_PLAYING | DSBSTATUS_LOOPING);
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_get_status(DWORD bufHandle, DWORD *pOutStatus) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf || !pOutStatus) {
        return DSERR_INVALIDPARAM;
    }
    *pOutStatus = buf->status;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_get_current_position(DWORD bufHandle, DWORD *pPlayCursor, DWORD *pWriteCursor) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf) {
        return DSERR_INVALIDPARAM;
    }
    if (pPlayCursor) {
        *pPlayCursor = buf->play_cursor;
    }
    if (pWriteCursor) {
        *pWriteCursor = buf->write_cursor;
    }
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_set_current_position(DWORD bufHandle, DWORD dwNewPosition) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf) {
        return DSERR_INVALIDPARAM;
    }
    if (buf->flags & DSBCAPS_PRIMARYBUFFER) {
        return DSERR_INVALIDCALL;
    }
    if (dwNewPosition >= buf->buffer_bytes) {
        return DSERR_INVALIDPARAM;
    }
    if (buf->wfx.nBlockAlign > 1u) {
        dwNewPosition -= (dwNewPosition % buf->wfx.nBlockAlign);
    }
    buf->play_cursor = dwNewPosition;
    buf->write_cursor = ds_pad_cursor(dwNewPosition, buf->buffer_bytes, &buf->wfx, HW_WRITE_CURSOR_MSEC_PAD);
    buf->phase_frac = 0;
    return DS_OK;
}

/* ---- Volume / Pan / Frequency ---- */

WASM_EXPORT HRESULT ds_buffer_set_volume(DWORD bufHandle, LONG lVolume) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf) {
        return DSERR_INVALIDPARAM;
    }
    if (!(buf->flags & DSBCAPS_CTRLVOLUME)) {
        return DSERR_CONTROLUNAVAIL;
    }
    if (lVolume < DSBVOLUME_MIN || lVolume > DSBVOLUME_MAX) {
        return DSERR_INVALIDPARAM;
    }
    buf->volume = lVolume;
    ds_update_buffer_attenuation(buf);
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_get_volume(DWORD bufHandle, LONG *pOutVolume) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf || !pOutVolume) {
        return DSERR_INVALIDPARAM;
    }
    if (!(buf->flags & DSBCAPS_CTRLVOLUME)) {
        return DSERR_CONTROLUNAVAIL;
    }
    *pOutVolume = buf->volume;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_set_pan(DWORD bufHandle, LONG lPan) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf) {
        return DSERR_INVALIDPARAM;
    }
    if (!(buf->flags & DSBCAPS_CTRLPAN)) {
        return DSERR_CONTROLUNAVAIL;
    }
    if (lPan < DSBPAN_LEFT || lPan > DSBPAN_RIGHT) {
        return DSERR_INVALIDPARAM;
    }
    buf->pan = lPan;
    ds_update_buffer_attenuation(buf);
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_get_pan(DWORD bufHandle, LONG *pOutPan) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf || !pOutPan) {
        return DSERR_INVALIDPARAM;
    }
    if (!(buf->flags & DSBCAPS_CTRLPAN)) {
        return DSERR_CONTROLUNAVAIL;
    }
    *pOutPan = buf->pan;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_set_frequency(DWORD bufHandle, DWORD dwFrequency) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf) {
        return DSERR_INVALIDPARAM;
    }
    if (!(buf->flags & DSBCAPS_CTRLFREQUENCY)) {
        return DSERR_CONTROLUNAVAIL;
    }
    if (dwFrequency == DSBFREQUENCY_ORIGINAL) {
        buf->frequency = buf->wfx.nSamplesPerSec;
        return DS_OK;
    }
    if (dwFrequency < DSBFREQUENCY_MIN || dwFrequency > DSBFREQUENCY_MAX) {
        return DSERR_INVALIDPARAM;
    }
    buf->frequency = dwFrequency;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_get_frequency(DWORD bufHandle, DWORD *pOutFreq) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf || !pOutFreq) {
        return DSERR_INVALIDPARAM;
    }
    if (!(buf->flags & DSBCAPS_CTRLFREQUENCY)) {
        return DSERR_CONTROLUNAVAIL;
    }
    *pOutFreq = buf->frequency;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_get_vol_pan(DWORD bufHandle, DS_VOLUMEPAN *pOutVolPan) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf || !pOutVolPan) {
        return DSERR_INVALIDPARAM;
    }
    *pOutVolPan = buf->volpan;
    return DS_OK;
}

/* ---- 3D listener / buffer attenuation (NT 5.1 ds3d.cpp Pan3D model) ---- */

WASM_EXPORT HRESULT ds_listener_set_params(DWORD dsHandle, const DS_3DLISTENER *pListener) {
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    if (!obj) {
        return DSERR_UNINITIALIZED;
    }
    if (!pListener) {
        return DSERR_INVALIDPARAM;
    }
    if (pListener->flDistanceFactor <= 0.0f ||
        pListener->flRolloffFactor < 0.0f || pListener->flRolloffFactor > 10.0f ||
        pListener->flDopplerFactor < 0.0f || pListener->flDopplerFactor > 10.0f) {
        return DSERR_INVALIDPARAM;
    }
    obj->listener = *pListener;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_listener_get_params(DWORD dsHandle, DS_3DLISTENER *pOutListener) {
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    if (!obj) {
        return DSERR_UNINITIALIZED;
    }
    if (!pOutListener) {
        return DSERR_INVALIDPARAM;
    }
    *pOutListener = obj->listener;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_set_3d_params(DWORD bufHandle, const DS_3DBUFFER *pParams) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf || !pParams) {
        return DSERR_INVALIDPARAM;
    }
    if (!(buf->flags & DSBCAPS_CTRL3D)) {
        return DSERR_CONTROLUNAVAIL;
    }
    if (!ds_is_valid_cone_angles(pParams->dwInsideConeAngle, pParams->dwOutsideConeAngle)) {
        return DSERR_INVALIDPARAM;
    }
    if (pParams->lConeOutsideVolume < DSBVOLUME_MIN || pParams->lConeOutsideVolume > DSBVOLUME_MAX) {
        return DSERR_INVALIDPARAM;
    }
    if (pParams->flMinDistance <= 0.0f || pParams->flMaxDistance <= pParams->flMinDistance) {
        return DSERR_INVALIDPARAM;
    }
    if (pParams->dwMode > DS3DMODE_DISABLE) {
        return DSERR_INVALIDPARAM;
    }
    buf->params_3d = *pParams;
    return DS_OK;
}

WASM_EXPORT HRESULT ds_buffer_get_3d_params(DWORD bufHandle, DS_3DBUFFER *pOutParams) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    if (!buf || !pOutParams) {
        return DSERR_INVALIDPARAM;
    }
    if (!(buf->flags & DSBCAPS_CTRL3D)) {
        return DSERR_CONTROLUNAVAIL;
    }
    *pOutParams = buf->params_3d;
    return DS_OK;
}

/*
 * Compute 3D volume/pan attenuation using the NT 5.1 CPan3dObject model:
 * distance rolloff, sound cone attenuation, and right-channel power pan.
 * Updates buf->volpan and buf->mute_3d and writes result to pOutVolPan if non-null.
 */
WASM_EXPORT HRESULT ds_buffer_compute_3d_attenuation(DWORD bufHandle, DS_VOLUMEPAN *pOutVolPan) {
    DS_BUFFER_SLOT *buf = ds_get_buf(bufHandle);
    DS_OBJECT_SLOT *obj;
    DS_3DBUFFER *p3d;
    DS_3DLISTENER *pl;
    DS_VEC3 rel, front, top, right;
    float dist, effDist, attDist, attCone, powerRight;
    LONG lVol3d, lPan3d, lTotalVol;

    if (!buf) {
        return DSERR_INVALIDPARAM;
    }
    if (!(buf->flags & DSBCAPS_CTRL3D)) {
        return DSERR_CONTROLUNAVAIL;
    }
    obj = ds_get_obj(buf->owner_ds);
    if (!obj) {
        return DSERR_UNINITIALIZED;
    }

    p3d = &buf->params_3d;
    pl = &obj->listener;

    if (p3d->dwMode == DS3DMODE_DISABLE) {
        buf->mute_3d = FALSE;
        ds_fill_volume_pan(buf->volume, DSBPAN_CENTER, &buf->volpan);
        if (pOutVolPan) {
            *pOutVolPan = buf->volpan;
        }
        return DS_OK;
    }

    if (p3d->dwMode == DS3DMODE_HEADRELATIVE) {
        rel = p3d->pos;
        front.x = 0.0f; front.y = 0.0f; front.z = 1.0f;
        top.x = 0.0f; top.y = 1.0f; top.z = 0.0f;
    } else {
        rel = ds_sub3(p3d->pos, pl->pos);
        front = ds_norm3(pl->orient_front);
        top = ds_norm3(pl->orient_top);
    }

    right = ds_norm3(ds_cross3(top, front));
    dist = ds_len3(rel);

    /* Distance attenuation (inverse rolloff clamped at min/max distance) */
    if ((buf->flags & DSBCAPS_MUTE3DATMAXDISTANCE) && dist >= p3d->flMaxDistance) {
        buf->mute_3d = TRUE;
        ds_fill_volume_pan(DSBVOLUME_MIN, DSBPAN_CENTER, &buf->volpan);
        if (pOutVolPan) {
            *pOutVolPan = buf->volpan;
        }
        return DS_OK;
    }

    effDist = dist;
    if (effDist > p3d->flMaxDistance) {
        effDist = p3d->flMaxDistance;
    }
    if (effDist <= p3d->flMinDistance || pl->flRolloffFactor <= 0.0f) {
        attDist = 1.0f;
    } else {
        attDist = p3d->flMinDistance / (p3d->flMinDistance + pl->flRolloffFactor * (effDist - p3d->flMinDistance));
    }

    /* Cone attenuation */
    attCone = 1.0f;
    if (p3d->dwInsideConeAngle < 360u && dist > 1e-6f) {
        DS_VEC3 toListener = ds_norm3(ds_sub3(pl->pos, p3d->pos));
        DS_VEC3 coneDir = ds_norm3(p3d->cone_orient);
        float c = ds_dot3(toListener, coneDir);
        float cosIn = ds_cos_deg_approx(p3d->dwInsideConeAngle / 2u);
        float cosOut = ds_cos_deg_approx(p3d->dwOutsideConeAngle / 2u);
        float outAmp = (float)ds_db_to_amp_factor(p3d->lConeOutsideVolume) / 65535.0f;
        if (c >= cosIn) {
            attCone = 1.0f;
        } else if (c <= cosOut) {
            attCone = outAmp;
        } else {
            float t = (c - cosOut) / (cosIn - cosOut);
            attCone = outAmp + t * (1.0f - outAmp);
        }
    }

    /* CPan3dObject::CalculateVolume: 2000 * log10(attenuation) - PAN3D_HRTF_ADJUSTMENT */
    {
        float totalAtt = attDist * attCone;
        if (totalAtt > 0.00001f) {
            lVol3d = (LONG)(2000.0f * ds_log10f(totalAtt)) - PAN3D_HRTF_ADJUSTMENT;
            if (lVol3d > 0) {
                lVol3d = 0;
            }
            if (lVol3d < DSBVOLUME_MIN) {
                lVol3d = DSBVOLUME_MIN;
            }
        } else {
            lVol3d = DSBVOLUME_MIN;
        }
    }

    /* CPan3dObject::CalculatePan from x projection onto listener right axis */
    if (dist > 1e-6f) {
        float xProj = ds_dot3(rel, right);
        powerRight = xProj / (2.0f * dist) + 0.5f;
    } else {
        powerRight = 0.5f;
    }

    if (powerRight >= 0.5f) {
        if (powerRight < 1.0f) {
            lPan3d = -(LONG)(3000.0f * ds_log10f(-2.0f * powerRight + 2.0f));
        } else {
            lPan3d = DSBPAN_RIGHT;
        }
    } else {
        if (powerRight > 0.0f) {
            lPan3d = (LONG)(3000.0f * ds_log10f(2.0f * powerRight));
        } else {
            lPan3d = DSBPAN_LEFT;
        }
    }
    lPan3d = BETWEEN(lPan3d, DSBPAN_LEFT, DSBPAN_RIGHT);

    lTotalVol = BETWEEN(buf->volume + lVol3d, DSBVOLUME_MIN, DSBVOLUME_MAX);
    buf->mute_3d = (lTotalVol == DSBVOLUME_MIN);
    ds_fill_volume_pan(lTotalVol, lPan3d, &buf->volpan);
    if (pOutVolPan) {
        *pOutVolPan = buf->volpan;
    }
    return DS_OK;
}

/* ---- Software PCM8/PCM16 stereo mixer with clamping (grace.cpp style) ---- */

static int16_t ds_clamp_i16(int32_t s) {
    if (s > 32767) {
        return 32767;
    }
    if (s < -32768) {
        return -32768;
    }
    return (int16_t)s;
}

/*
 * Mix all playing secondary buffers belonging to dsHandle into an interleaved
 * stereo signed 16-bit PCM output buffer (frameCount * 2 int16 samples).
 * Returns the number of buffers that contributed audio.
 */
WASM_EXPORT DWORD ds_mix_stereo_pcm16(
    DWORD dsHandle,
    int16_t *pOutStereo,
    DWORD frameCount,
    DWORD outputSampleRate)
{
    DS_OBJECT_SLOT *obj = ds_get_obj(dsHandle);
    DWORD i, f;
    DWORD activeCount = 0;

    if (!obj || !pOutStereo || frameCount == 0 || outputSampleRate == 0) {
        return 0;
    }

    ds_zero(pOutStereo, frameCount * 4u);

    for (i = 0; i < DS_MAX_BUFFERS; i++) {
        DS_BUFFER_SLOT *buf = &g_buffers[i];
        const BYTE *src;
        DWORD blockAlign;
        DWORD totalFrames;
        DWORD curFrame;
        DWORD step16;
        DWORD ampL, ampR;
        BOOL looping;

        if (!buf->in_use || buf->owner_ds != dsHandle) {
            continue;
        }
        if (buf->flags & DSBCAPS_PRIMARYBUFFER) {
            continue;
        }
        if (!(buf->status & DSBSTATUS_PLAYING)) {
            continue;
        }
        if (buf->mute_3d) {
            continue;
        }
        if (buf->wfx.wFormatTag != WAVE_FORMAT_PCM) {
            continue;
        }
        if (buf->wfx.nBlockAlign == 0) {
            continue;
        }

        blockAlign = buf->wfx.nBlockAlign;
        totalFrames = buf->buffer_bytes / blockAlign;
        if (totalFrames == 0) {
            continue;
        }

        src = g_audio_pool[buf->storage_slot];
        curFrame = buf->play_cursor / blockAlign;
        step16 = (DWORD)(((uint64_t)buf->frequency << 16) / (uint64_t)outputSampleRate);
        if (step16 == 0) {
            step16 = 1u;
        }
        ampL = buf->volpan.dwTotalLeftAmpFactor;
        ampR = buf->volpan.dwTotalRightAmpFactor;
        looping = (buf->status & DSBSTATUS_LOOPING) != 0u;
        activeCount++;

        for (f = 0; f < frameCount; f++) {
            DWORD off = curFrame * blockAlign;
            int32_t sL = 0;
            int32_t sR = 0;
            int32_t outL, outR;
            DWORD adv;

            if (buf->wfx.wBitsPerSample == 8u) {
                if (buf->wfx.nChannels == 1u) {
                    int32_t m = ((int32_t)src[off] - 128) << 8;
                    sL = m;
                    sR = m;
                } else {
                    sL = ((int32_t)src[off] - 128) << 8;
                    sR = ((int32_t)src[off + 1u] - 128) << 8;
                }
            } else {
                /* 16-bit signed little-endian PCM */
                int16_t l16 = (int16_t)((WORD)src[off] | ((WORD)src[off + 1u] << 8));
                if (buf->wfx.nChannels == 1u) {
                    sL = l16;
                    sR = l16;
                } else {
                    int16_t r16 = (int16_t)((WORD)src[off + 2u] | ((WORD)src[off + 3u] << 8));
                    sL = l16;
                    sR = r16;
                }
            }

            /* Apply 16-bit linear attenuation factor (0..65535) */
            sL = (sL * (int32_t)ampL) >> 16;
            sR = (sR * (int32_t)ampR) >> 16;

            outL = (int32_t)pOutStereo[f * 2u] + sL;
            outR = (int32_t)pOutStereo[f * 2u + 1u] + sR;
            pOutStereo[f * 2u] = ds_clamp_i16(outL);
            pOutStereo[f * 2u + 1u] = ds_clamp_i16(outR);

            buf->phase_frac += step16;
            adv = buf->phase_frac >> 16;
            buf->phase_frac &= 0xFFFFu;
            curFrame += adv;

            if (curFrame >= totalFrames) {
                if (looping) {
                    curFrame %= totalFrames;
                } else {
                    buf->play_cursor = 0;
                    buf->write_cursor = 0;
                    buf->phase_frac = 0;
                    buf->status &= ~(DSBSTATUS_PLAYING | DSBSTATUS_LOOPING);
                    break;
                }
            }
        }

        if (buf->status & DSBSTATUS_PLAYING) {
            buf->play_cursor = curFrame * blockAlign;
            buf->write_cursor = ds_pad_cursor(buf->play_cursor, buf->buffer_bytes, &buf->wfx, HW_WRITE_CURSOR_MSEC_PAD);
        }
    }

    return activeCount;
}

/*
 * Standalone helper: convert & mix unsigned 8-bit PCM into an existing stereo
 * signed 16-bit PCM output buffer with explicit dB volume and pan.
 */
WASM_EXPORT void ds_mix_pcm8_to_pcm16_stereo(
    const BYTE *pSrc,
    DWORD frameCount,
    BYTE channels,
    LONG lVolume,
    LONG lPan,
    int16_t *pOutStereo)
{
    DS_VOLUMEPAN vp;
    DWORD f;
    if (!pSrc || !pOutStereo || frameCount == 0 || (channels != 1u && channels != 2u)) {
        return;
    }
    ds_fill_volume_pan(lVolume, lPan, &vp);
    for (f = 0; f < frameCount; f++) {
        int32_t sL, sR;
        if (channels == 1u) {
            int32_t m = ((int32_t)pSrc[f] - 128) << 8;
            sL = m;
            sR = m;
        } else {
            sL = ((int32_t)pSrc[f * 2u] - 128) << 8;
            sR = ((int32_t)pSrc[f * 2u + 1u] - 128) << 8;
        }
        sL = (sL * (int32_t)vp.dwTotalLeftAmpFactor) >> 16;
        sR = (sR * (int32_t)vp.dwTotalRightAmpFactor) >> 16;
        pOutStereo[f * 2u] = ds_clamp_i16((int32_t)pOutStereo[f * 2u] + sL);
        pOutStereo[f * 2u + 1u] = ds_clamp_i16((int32_t)pOutStereo[f * 2u + 1u] + sR);
    }
}
