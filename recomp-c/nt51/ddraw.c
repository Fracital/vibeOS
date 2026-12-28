/*
 * NT 5.1 (Windows XP) ddraw.dll core DirectDraw logic ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/ddraw.h:
 *       DD_OK / DDERR_* HRESULT codes, MAKEFOURCC, DDSD_*, DDPF_*, DDSCAPS_*,
 *       DDBLT_*, DDBLTFAST_*, DDCKEY_*, DDCAPS_*, DDCKEYCAPS_*, DDFXCAPS_*,
 *       DDPCAPS_*, DDLOCK_*, DDFLIP_*, DDPIXELFORMAT, DDCOLORKEY, DDCAPS,
 *       DDSURFACEDESC, DDSURFACEDESC2
 *   - multimedia/directx/dxg/dd/ddraw/main/ddcsurf.c:
 *       alignPitch, GetBytesFromPixels, ComputePitch, DXT block size check,
 *       pixel format and surface desc validation
 *   - multimedia/directx/dxg/dd/ddraw/main/misc.c:
 *       IsDifferentPixelFormat
 *   - multimedia/directx/dxg/dd/ddraw/main/ddraw.c:
 *       DirectDraw object lifecycle, cooperative level, GetCaps, FourCC codes
 *   - multimedia/directx/dxg/dd/ddraw/main/ddmode.c:
 *       display mode validation, enumeration, SetDisplayMode, RestoreDisplayMode
 *   - multimedia/directx/dxg/dd/ddraw/main/ddpal.c:
 *       palette lifecycle, GetCaps, SetEntries, GetEntries, IsEqual,
 *       surface palette attach/query
 *   - multimedia/directx/dxg/dd/ddraw/main/ddclip.c:
 *       clipper lifecycle, SetHWnd/GetHWnd, SetClipList/GetClipList,
 *       IsClipListChanged, surface clipper attach/query
 *   - multimedia/directx/dxg/dd/ddraw/main/ddsckey.c:
 *       CheckColorKey, GetColorKey, SetColorKey
 *   - multimedia/directx/dxg/dd/ddraw/main/ddsurf.c:
 *       surface lifecycle, Flip chain rotation, Lock/Unlock state machine,
 *       IsLost/Restore, GetAttachedSurface
 *   - multimedia/directx/dxg/dd/ddraw/main/ddsblt.c:
 *       Blt and BltFast validation, rect clipping, color-key filtering,
 *       color fill, overlap-safe software blitter
 *
 * Zero imports, static pools, no libc, plain ASCII only.
 * Any 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / DirectDraw base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef uint32_t HWND_ID;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- ddraw.h HRESULT / DDERR_* codes ---- */

#define _FACDD 0x876u
#define MAKE_DDHRESULT(code) ((HRESULT)(0x80000000u | ((_FACDD) << 16) | (uint32_t)(code)))

#define DD_OK                                   ((HRESULT)0)
#define DD_FALSE                                ((HRESULT)1)
#define E_FAIL                                  ((HRESULT)0x80004005u)
#define E_INVALIDARG                            ((HRESULT)0x80070057u)
#define E_OUTOFMEMORY                           ((HRESULT)0x8007000Eu)
#define E_NOTIMPL                               ((HRESULT)0x80004001u)

#define DDERR_ALREADYINITIALIZED                MAKE_DDHRESULT(5)
#define DDERR_CANNOTATTACHSURFACE               MAKE_DDHRESULT(10)
#define DDERR_CANNOTDETACHSURFACE               MAKE_DDHRESULT(20)
#define DDERR_GENERIC                           E_FAIL
#define DDERR_HEIGHTALIGN                       MAKE_DDHRESULT(90)
#define DDERR_INCOMPATIBLEPRIMARY               MAKE_DDHRESULT(95)
#define DDERR_INVALIDCAPS                       MAKE_DDHRESULT(100)
#define DDERR_INVALIDCLIPLIST                   MAKE_DDHRESULT(110)
#define DDERR_INVALIDMODE                       MAKE_DDHRESULT(120)
#define DDERR_INVALIDOBJECT                     MAKE_DDHRESULT(130)
#define DDERR_INVALIDPARAMS                     E_INVALIDARG
#define DDERR_INVALIDPIXELFORMAT                MAKE_DDHRESULT(145)
#define DDERR_INVALIDRECT                       MAKE_DDHRESULT(150)
#define DDERR_LOCKEDSURFACES                    MAKE_DDHRESULT(160)
#define DDERR_NOCLIPLIST                        MAKE_DDHRESULT(205)
#define DDERR_NOCOOPERATIVELEVELSET             MAKE_DDHRESULT(212)
#define DDERR_NOCOLORKEY                        MAKE_DDHRESULT(215)
#define DDERR_NOEXCLUSIVEMODE                   MAKE_DDHRESULT(225)
#define DDERR_NOFLIPHW                          MAKE_DDHRESULT(230)
#define DDERR_NOTFOUND                          MAKE_DDHRESULT(255)
#define DDERR_OUTOFMEMORY                       E_OUTOFMEMORY
#define DDERR_OUTOFVIDEOMEMORY                  MAKE_DDHRESULT(380)
#define DDERR_PALETTEBUSY                       MAKE_DDHRESULT(387)
#define DDERR_COLORKEYNOTSET                    MAKE_DDHRESULT(400)
#define DDERR_SURFACEALREADYATTACHED            MAKE_DDHRESULT(410)
#define DDERR_SURFACEBUSY                       MAKE_DDHRESULT(430)
#define DDERR_CANTLOCKSURFACE                   MAKE_DDHRESULT(435)
#define DDERR_SURFACELOST                       MAKE_DDHRESULT(450)
#define DDERR_SURFACENOTATTACHED                MAKE_DDHRESULT(460)
#define DDERR_TOOBIGHEIGHT                      MAKE_DDHRESULT(470)
#define DDERR_TOOBIGSIZE                        MAKE_DDHRESULT(480)
#define DDERR_TOOBIGWIDTH                       MAKE_DDHRESULT(490)
#define DDERR_UNSUPPORTED                       E_NOTIMPL
#define DDERR_UNSUPPORTEDFORMAT                 MAKE_DDHRESULT(510)
#define DDERR_UNSUPPORTEDMASK                   MAKE_DDHRESULT(520)
#define DDERR_WASSTILLDRAWING                   MAKE_DDHRESULT(540)
#define DDERR_DDSCAPSCOMPLEXREQUIRED            MAKE_DDHRESULT(542)
#define DDERR_PRIMARYSURFACEALREADYEXISTS       MAKE_DDHRESULT(564)
#define DDERR_CLIPPERISUSINGHWND                MAKE_DDHRESULT(567)
#define DDERR_NOCLIPPERATTACHED                 MAKE_DDHRESULT(568)
#define DDERR_NOHWND                            MAKE_DDHRESULT(569)
#define DDERR_HWNDALREADYSET                    MAKE_DDHRESULT(571)
#define DDERR_NOPALETTEATTACHED                 MAKE_DDHRESULT(572)
#define DDERR_BLTFASTCANTCLIP                   MAKE_DDHRESULT(574)
#define DDERR_NOTFLIPPABLE                      MAKE_DDHRESULT(582)
#define DDERR_NOTLOCKED                         MAKE_DDHRESULT(584)
#define DDERR_NOTPALETTIZED                     MAKE_DDHRESULT(589)

/* ---- FourCC helper ---- */

#define DD_MAKEFOURCC(c0, c1, c2, c3) \
    ((DWORD)(BYTE)(c0) | ((DWORD)(BYTE)(c1) << 8) | \
     ((DWORD)(BYTE)(c2) << 16) | ((DWORD)(BYTE)(c3) << 24))

#define FOURCC_DXT1 DD_MAKEFOURCC('D','X','T','1')
#define FOURCC_DXT2 DD_MAKEFOURCC('D','X','T','2')
#define FOURCC_DXT3 DD_MAKEFOURCC('D','X','T','3')
#define FOURCC_DXT4 DD_MAKEFOURCC('D','X','T','4')
#define FOURCC_DXT5 DD_MAKEFOURCC('D','X','T','5')
#define FOURCC_YUY2 DD_MAKEFOURCC('Y','U','Y','2')
#define FOURCC_UYVY DD_MAKEFOURCC('U','Y','V','Y')
#define FOURCC_YV12 DD_MAKEFOURCC('Y','V','1','2')
#define FOURCC_NV12 DD_MAKEFOURCC('N','V','1','2')

/* ---- DDSD_* surface description flags ---- */

#define DDSD_CAPS               0x00000001u
#define DDSD_HEIGHT             0x00000002u
#define DDSD_WIDTH              0x00000004u
#define DDSD_PITCH              0x00000008u
#define DDSD_BACKBUFFERCOUNT    0x00000020u
#define DDSD_ZBUFFERBITDEPTH    0x00000040u
#define DDSD_ALPHABITDEPTH      0x00000080u
#define DDSD_LPSURFACE          0x00000800u
#define DDSD_PIXELFORMAT        0x00001000u
#define DDSD_CKDESTOVERLAY      0x00002000u
#define DDSD_CKDESTBLT          0x00004000u
#define DDSD_CKSRCOVERLAY       0x00008000u
#define DDSD_CKSRCBLT           0x00010000u
#define DDSD_MIPMAPCOUNT        0x00020000u
#define DDSD_REFRESHRATE        0x00040000u
#define DDSD_LINEARSIZE         0x00080000u
#define DDSD_DEPTH              0x00800000u

/* ---- DDPF_* pixel format flags ---- */

#define DDPF_ALPHAPIXELS        0x00000001u
#define DDPF_ALPHA              0x00000002u
#define DDPF_FOURCC             0x00000004u
#define DDPF_PALETTEINDEXED4    0x00000008u
#define DDPF_PALETTEINDEXEDTO8  0x00000010u
#define DDPF_PALETTEINDEXED8    0x00000020u
#define DDPF_RGB                0x00000040u
#define DDPF_COMPRESSED         0x00000080u
#define DDPF_RGBTOYUV           0x00000100u
#define DDPF_YUV                0x00000200u
#define DDPF_ZBUFFER            0x00000400u
#define DDPF_PALETTEINDEXED1    0x00000800u
#define DDPF_PALETTEINDEXED2    0x00001000u
#define DDPF_ZPIXELS            0x00002000u
#define DDPF_STENCILBUFFER      0x00004000u
#define DDPF_ALPHAPREMULT       0x00008000u
#define DDPF_LUMINANCE          0x00020000u
#define DDPF_BUMPLUMINANCE      0x00040000u
#define DDPF_BUMPDUDV           0x00080000u

/* ---- DDSCAPS_* flags ---- */

#define DDSCAPS_ALPHA           0x00000002u
#define DDSCAPS_BACKBUFFER      0x00000004u
#define DDSCAPS_COMPLEX         0x00000008u
#define DDSCAPS_FLIP            0x00000010u
#define DDSCAPS_FRONTBUFFER     0x00000020u
#define DDSCAPS_OFFSCREENPLAIN  0x00000040u
#define DDSCAPS_OVERLAY         0x00000080u
#define DDSCAPS_PALETTE         0x00000100u
#define DDSCAPS_PRIMARYSURFACE  0x00000200u
#define DDSCAPS_SYSTEMMEMORY    0x00000800u
#define DDSCAPS_TEXTURE         0x00001000u
#define DDSCAPS_3DDEVICE        0x00002000u
#define DDSCAPS_VIDEOMEMORY     0x00004000u
#define DDSCAPS_VISIBLE         0x00008000u
#define DDSCAPS_WRITEONLY       0x00010000u
#define DDSCAPS_ZBUFFER         0x00020000u
#define DDSCAPS_OWNDC           0x00040000u
#define DDSCAPS_MIPMAP          0x00400000u
#define DDSCAPS_LOCALVIDMEM     0x10000000u
#define DDSCAPS_NONLOCALVIDMEM  0x20000000u

/* ---- DDCKEY_* / DDCKEYCAPS_* flags ---- */

#define DDCKEY_COLORSPACE       0x00000001u
#define DDCKEY_DESTBLT          0x00000002u
#define DDCKEY_DESTOVERLAY      0x00000004u
#define DDCKEY_SRCBLT           0x00000008u
#define DDCKEY_SRCOVERLAY       0x00000010u

#define DDCKEYCAPS_DESTBLT          0x00000001u
#define DDCKEYCAPS_DESTBLTCLRSPACE  0x00000002u
#define DDCKEYCAPS_DESTOVERLAY      0x00000010u
#define DDCKEYCAPS_SRCBLT           0x00000200u
#define DDCKEYCAPS_SRCBLTCLRSPACE   0x00000400u
#define DDCKEYCAPS_SRCOVERLAY       0x00002000u

/* ---- DDCAPS_* / DDFXCAPS_* flags ---- */

#define DDCAPS_BLT              0x00000040u
#define DDCAPS_BLTFOURCC        0x00000100u
#define DDCAPS_BLTSTRETCH       0x00000200u
#define DDCAPS_GDI              0x00000400u
#define DDCAPS_OVERLAY          0x00000800u
#define DDCAPS_PALETTE          0x00008000u
#define DDCAPS_COLORKEY         0x00400000u
#define DDCAPS_BLTCOLORFILL     0x04000000u
#define DDCAPS_BLTDEPTHFILL     0x10000000u
#define DDCAPS_CANBLTSYSMEM     0x80000000u

#define DDFXCAPS_BLTMIRRORLEFTRIGHT 0x00000040u
#define DDFXCAPS_BLTMIRRORUPDOWN    0x00000080u
#define DDFXCAPS_BLTSHRINKX         0x00000400u
#define DDFXCAPS_BLTSHRINKY         0x00001000u
#define DDFXCAPS_BLTSTRETCHX        0x00004000u
#define DDFXCAPS_BLTSTRETCHY        0x00010000u

/* ---- DDBLT_* / DDBLTFAST_* flags ---- */

#define DDBLT_COLORFILL         0x00000400u
#define DDBLT_DDFX              0x00000800u
#define DDBLT_KEYDEST           0x00002000u
#define DDBLT_KEYDESTOVERLAY    0x00004000u
#define DDBLT_KEYDESTOVERRIDE   0x00004000u
#define DDBLT_KEYSRC            0x00008000u
#define DDBLT_KEYSRCOVERRIDE    0x00010000u
#define DDBLT_ROP               0x00020000u
#define DDBLT_WAIT              0x01000000u
#define DDBLT_DONOTWAIT         0x08000000u

#define DDBLTFAST_NOCOLORKEY    0x00000000u
#define DDBLTFAST_SRCCOLORKEY   0x00000001u
#define DDBLTFAST_DESTCOLORKEY  0x00000002u
#define DDBLTFAST_WAIT          0x00000010u
#define DDBLTFAST_DONOTWAIT     0x00000020u

/* ---- DDPCAPS_* flags ---- */

#define DDPCAPS_4BIT            0x00000001u
#define DDPCAPS_8BITENTRIES     0x00000002u
#define DDPCAPS_8BIT            0x00000004u
#define DDPCAPS_PRIMARYSURFACE  0x00000010u
#define DDPCAPS_ALLOW256        0x00000040u
#define DDPCAPS_VSYNC           0x00000080u
#define DDPCAPS_1BIT            0x00000100u
#define DDPCAPS_2BIT            0x00000200u
#define DDPCAPS_ALPHA           0x00000400u

/* ---- DDLOCK_* / DDFLIP_* / DDSCL_* flags ---- */

#define DDLOCK_WAIT             0x00000001u
#define DDLOCK_READONLY         0x00000010u
#define DDLOCK_WRITEONLY        0x00000020u
#define DDLOCK_DISCARDCONTENTS  0x00002000u
#define DDLOCK_DONOTWAIT        0x00004000u

#define DDFLIP_WAIT             0x00000001u
#define DDFLIP_NOVSYNC          0x00000008u
#define DDFLIP_DONOTWAIT        0x00000020u

#define DDSCL_FULLSCREEN        0x00000001u
#define DDSCL_ALLOWREBOOT       0x00000002u
#define DDSCL_NORMAL            0x00000008u
#define DDSCL_EXCLUSIVE         0x00000010u
#define DDSCL_ALLOWMODEX        0x00000040u

/* ---- Limits for static pools ---- */

#define MAX_DD_OBJECTS      8
#define MAX_SURFACES        64
#define MAX_PALETTES        32
#define MAX_CLIPPERS        32
#define MAX_CLIP_RECTS      64
#define MAX_FLIP_CHAIN      8
#define MAX_SURFACE_DIM     4096u
#define PIXEL_ARENA_BYTES   (1024u * 1024u) /* 1 MiB static pixel buffer arena */

#define DD_VIDMEM_TOTAL     (64u * 1024u * 1024u) /* 64 MiB reported */
#define DD_DEFAULT_ALIGN    4u

/* ---- Minimal structs matching NT 5.1 layout ---- */

typedef struct {
    LONG left;
    LONG top;
    LONG right;
    LONG bottom;
} DD_RECT;

typedef struct {
    DWORD dwColorSpaceLowValue;
    DWORD dwColorSpaceHighValue;
} DD_COLORKEY;

typedef struct {
    DWORD dwSize;
    DWORD dwFlags;
    DWORD dwFourCC;
    DWORD dwBitCount;   /* dwRGBBitCount / dwYUVBitCount / dwZBufferBitDepth */
    DWORD dwRBitMask;   /* dwYBitMask */
    DWORD dwGBitMask;   /* dwUBitMask */
    DWORD dwBBitMask;   /* dwVBitMask */
    DWORD dwABitMask;   /* dwRGBAlphaBitMask / dwRGBZBitMask */
} DD_PIXELFORMAT;

typedef struct {
    BYTE peRed;
    BYTE peGreen;
    BYTE peBlue;
    BYTE peFlags;
} DD_PALETTEENTRY;

typedef struct {
    DWORD dwWidth;
    DWORD dwHeight;
    DWORD dwBpp;
    DWORD dwRefreshRate;
    DWORD dwRMask;
    DWORD dwGMask;
    DWORD dwBMask;
} DD_DISPLAYMODE;

/* ---- Internal static pool objects ---- */

typedef struct {
    BOOL  used;
    DWORD refCount;
    DWORD coopLevel;
    HWND_ID hwnd;
    DWORD curWidth;
    DWORD curHeight;
    DWORD curBpp;
    DWORD curRefresh;
    DWORD origWidth;
    DWORD origHeight;
    DWORD origBpp;
    DWORD origRefresh;
    DWORD modeChanged;
    DWORD vidMemUsed;
    DWORD alignOffscreen;
    DWORD alignOverlay;
    DWORD alignTexture;
    DWORD alignZBuffer;
    DWORD alignAlpha;
} DD_OBJECT;

typedef struct {
    BOOL  used;
    DWORD refCount;
    DWORD ddHandle;
    DWORD dwCaps;
    DWORD entryCount;
    DD_PALETTEENTRY entries[256];
} DD_PALETTE;

typedef struct {
    BOOL  used;
    DWORD refCount;
    DWORD ddHandle;
    HWND_ID hwnd;
    BOOL  changed;
    DWORD rectCount;
    DD_RECT rects[MAX_CLIP_RECTS];
} DD_CLIPPER;

typedef struct {
    BOOL  used;
    DWORD refCount;
    DWORD ddHandle;
    DWORD dwFlags;
    DWORD dwCaps;
    DWORD dwWidth;
    DWORD dwHeight;
    DWORD lPitch;
    DWORD dwLinearSize;
    DWORD dwByteSize;
    DD_PIXELFORMAT pf;
    BOOL  hasSrcBltCK;
    BOOL  hasDestBltCK;
    BOOL  hasSrcOverlayCK;
    BOOL  hasDestOverlayCK;
    DD_COLORKEY ckSrcBlt;
    DD_COLORKEY ckDestBlt;
    DD_COLORKEY ckSrcOverlay;
    DD_COLORKEY ckDestOverlay;
    int32_t paletteHandle;   /* -1 = none */
    int32_t clipperHandle;   /* -1 = none */
    int32_t nextFlip;        /* -1 = none, circular chain for flippable */
    int32_t chainRoot;       /* -1 = standalone */
    BOOL  isPrimary;
    BOOL  isLost;
    BOOL  isLocked;
    DWORD lockFlags;
    DD_RECT lockRect;
    DWORD pixelOffset;       /* offset in g_pixel_arena */
    BOOL  hasPixels;
} DD_SURFACE;

/* ---- Global static pools ---- */

static DD_OBJECT  g_dd[MAX_DD_OBJECTS];
static DD_PALETTE g_pal[MAX_PALETTES];
static DD_CLIPPER g_clip[MAX_CLIPPERS];
static DD_SURFACE g_surf[MAX_SURFACES];
static BYTE       g_pixel_arena[PIXEL_ARENA_BYTES];
static DWORD      g_arena_bump = 0u;

/* Standard NT 5.1 display mode table */
static const DD_DISPLAYMODE g_modes[] = {
    {  320u,  200u,  8u, 60u, 0x00000000u, 0x00000000u, 0x00000000u },
    {  320u,  240u,  8u, 60u, 0x00000000u, 0x00000000u, 0x00000000u },
    {  640u,  480u,  8u, 60u, 0x00000000u, 0x00000000u, 0x00000000u },
    {  640u,  480u, 16u, 60u, 0x0000F800u, 0x000007E0u, 0x0000001Fu },
    {  640u,  480u, 32u, 60u, 0x00FF0000u, 0x0000FF00u, 0x000000FFu },
    {  800u,  600u,  8u, 60u, 0x00000000u, 0x00000000u, 0x00000000u },
    {  800u,  600u, 16u, 60u, 0x0000F800u, 0x000007E0u, 0x0000001Fu },
    {  800u,  600u, 32u, 60u, 0x00FF0000u, 0x0000FF00u, 0x000000FFu },
    { 1024u,  768u, 16u, 60u, 0x0000F800u, 0x000007E0u, 0x0000001Fu },
    { 1024u,  768u, 32u, 60u, 0x00FF0000u, 0x0000FF00u, 0x000000FFu },
    { 1280u, 1024u, 16u, 60u, 0x0000F800u, 0x000007E0u, 0x0000001Fu },
    { 1280u, 1024u, 32u, 60u, 0x00FF0000u, 0x0000FF00u, 0x000000FFu }
};
#define NUM_DISPLAY_MODES ((DWORD)(sizeof(g_modes) / sizeof(g_modes[0])))

static const DWORD g_fourcc_codes[] = {
    FOURCC_DXT1,
    FOURCC_DXT2,
    FOURCC_DXT3,
    FOURCC_DXT4,
    FOURCC_DXT5,
    FOURCC_YUY2,
    FOURCC_UYVY,
    FOURCC_YV12,
    FOURCC_NV12
};
#define NUM_FOURCC_CODES ((DWORD)(sizeof(g_fourcc_codes) / sizeof(g_fourcc_codes[0])))

/* ---- Internal freestanding memory helpers ---- */

static void dd_zero_bytes(void *ptr, DWORD count) {
    BYTE *p = (BYTE *)ptr;
    DWORD i;
    for (i = 0u; i < count; i++) {
        p[i] = 0u;
    }
}

static void dd_copy_pf(DD_PIXELFORMAT *dst, const DD_PIXELFORMAT *src) {
    dst->dwSize     = src->dwSize;
    dst->dwFlags    = src->dwFlags;
    dst->dwFourCC   = src->dwFourCC;
    dst->dwBitCount = src->dwBitCount;
    dst->dwRBitMask = src->dwRBitMask;
    dst->dwGBitMask = src->dwGBitMask;
    dst->dwBBitMask = src->dwBBitMask;
    dst->dwABitMask = src->dwABitMask;
}

static void dd_copy_rect(DD_RECT *dst, const DD_RECT *src) {
    dst->left   = src->left;
    dst->top    = src->top;
    dst->right  = src->right;
    dst->bottom = src->bottom;
}

static BOOL dd_valid_obj(int32_t h) {
    return (h >= 0 && h < MAX_DD_OBJECTS && g_dd[h].used) ? TRUE : FALSE;
}

static BOOL dd_valid_surf(int32_t h) {
    return (h >= 0 && h < MAX_SURFACES && g_surf[h].used) ? TRUE : FALSE;
}

static BOOL dd_valid_pal(int32_t h) {
    return (h >= 0 && h < MAX_PALETTES && g_pal[h].used) ? TRUE : FALSE;
}

static BOOL dd_valid_clip(int32_t h) {
    return (h >= 0 && h < MAX_CLIPPERS && g_clip[h].used) ? TRUE : FALSE;
}

/* ---- Reset all pools (useful for test isolation) ---- */

WASM_EXPORT void dd_reset_all(void) {
    dd_zero_bytes(g_dd, (DWORD)sizeof(g_dd));
    dd_zero_bytes(g_pal, (DWORD)sizeof(g_pal));
    dd_zero_bytes(g_clip, (DWORD)sizeof(g_clip));
    dd_zero_bytes(g_surf, (DWORD)sizeof(g_surf));
    g_arena_bump = 0u;
}

/* ============================================================================
 * 1. FourCC, Pitch, Pixel Format & Size Helpers (ddcsurf.c / misc.c)
 * ============================================================================ */

WASM_EXPORT DWORD dd_make_fourcc(BYTE c0, BYTE c1, BYTE c2, BYTE c3) {
    return DD_MAKEFOURCC(c0, c1, c2, c3);
}

/* GetDxtBlkSize: bytes per 4x4 block for DXT1..DXT5, else 0 */
WASM_EXPORT DWORD dd_get_dxt_blk_size(DWORD fourcc) {
    switch (fourcc) {
    case FOURCC_DXT1:
        return 8u;
    case FOURCC_DXT2:
    case FOURCC_DXT3:
    case FOURCC_DXT4:
    case FOURCC_DXT5:
        return 16u;
    default:
        return 0u;
    }
}

WASM_EXPORT BOOL dd_is_dxt_fourcc(DWORD fourcc) {
    return dd_get_dxt_blk_size(fourcc) != 0u ? TRUE : FALSE;
}

WASM_EXPORT BOOL dd_is_yuv_fourcc(DWORD fourcc) {
    switch (fourcc) {
    case FOURCC_YUY2:
    case FOURCC_UYVY:
    case FOURCC_YV12:
    case FOURCC_NV12:
        return TRUE;
    default:
        return FALSE;
    }
}

WASM_EXPORT DWORD dd_get_fourcc_bpp(DWORD fourcc) {
    switch (fourcc) {
    case FOURCC_DXT1:
        return 4u;
    case FOURCC_DXT2:
    case FOURCC_DXT3:
    case FOURCC_DXT4:
    case FOURCC_DXT5:
        return 8u;
    case FOURCC_YUY2:
    case FOURCC_UYVY:
        return 16u;
    case FOURCC_YV12:
    case FOURCC_NV12:
        return 12u;
    default:
        return 0u;
    }
}

/* Ported from ddcsurf.c: alignPitch */
WASM_EXPORT DWORD dd_align_pitch(DWORD pitch, DWORD align) {
    DWORD remain;
    if (align == 0u) {
        return pitch;
    }
    remain = pitch % align;
    if (remain == 0u) {
        return pitch;
    }
    return pitch + (align - remain);
}

/* Ported from ddcsurf.c: GetBytesFromPixels */
WASM_EXPORT DWORD dd_get_bytes_from_pixels(DWORD pixels, UINT bpp) {
    switch (bpp) {
    case 1u:  return (pixels + 7u) / 8u;
    case 2u:  return (pixels + 3u) / 4u;
    case 4u:  return (pixels + 1u) / 2u;
    case 8u:  return pixels;
    case 16u: return pixels * 2u;
    case 24u: return pixels * 3u;
    case 32u: return pixels * 4u;
    default:  return 0u;
    }
}

/* Ported from ddcsurf.c: ComputePitch */
WASM_EXPORT DWORD dd_compute_pitch(int32_t ddHandle, DWORD caps, DWORD width, UINT bpp) {
    DWORD pitch = dd_get_bytes_from_pixels(width, bpp);
    DWORD align = DD_DEFAULT_ALIGN;

    if (pitch == 0u) {
        return 0u;
    }
    if (caps & DDSCAPS_SYSTEMMEMORY) {
        return dd_align_pitch(pitch, 4u);
    }
    if (dd_valid_obj(ddHandle)) {
        const DD_OBJECT *obj = &g_dd[ddHandle];
        if (caps & DDSCAPS_OVERLAY) {
            align = obj->alignOverlay;
        } else if (caps & DDSCAPS_TEXTURE) {
            align = obj->alignTexture;
        } else if (caps & DDSCAPS_ZBUFFER) {
            align = obj->alignZBuffer;
        } else if (caps & DDSCAPS_ALPHA) {
            align = obj->alignAlpha;
        } else {
            align = obj->alignOffscreen;
        }
    }
    return dd_align_pitch(pitch, align);
}

/* Compute total byte size for uncompressed or DXT/YUV surface */
WASM_EXPORT DWORD dd_compute_surface_bytes(
    DWORD width,
    DWORD height,
    DWORD pitch,
    DWORD pfFlags,
    DWORD fourcc,
    DWORD bpp
) {
    if (width == 0u || height == 0u) {
        return 0u;
    }
    if (pfFlags & DDPF_FOURCC) {
        DWORD blk = dd_get_dxt_blk_size(fourcc);
        if (blk != 0u) {
            DWORD bx = (width + 3u) / 4u;
            DWORD by = (height + 3u) / 4u;
            return bx * by * blk;
        }
        if (fourcc == FOURCC_YV12 || fourcc == FOURCC_NV12) {
            return (width * height * 3u) / 2u;
        }
        if (fourcc == FOURCC_YUY2 || fourcc == FOURCC_UYVY) {
            DWORD row = (pitch != 0u) ? pitch : (width * 2u);
            return row * height;
        }
        return 0u;
    }
    if (pitch == 0u) {
        pitch = dd_align_pitch(dd_get_bytes_from_pixels(width, bpp), 4u);
    }
    return pitch * height;
}

/* Count trailing zero bits (shift) for an RGB channel mask */
WASM_EXPORT DWORD dd_mask_shift(DWORD mask) {
    DWORD shift = 0u;
    if (mask == 0u) {
        return 0u;
    }
    while ((mask & 1u) == 0u) {
        mask >>= 1u;
        shift++;
    }
    return shift;
}

/* Count set bits in a channel mask */
WASM_EXPORT DWORD dd_mask_bits(DWORD mask) {
    DWORD bits = 0u;
    while (mask != 0u) {
        bits += (mask & 1u);
        mask >>= 1u;
    }
    return bits;
}

/* Pack 8-bit R,G,B,A into a pixel value using explicit bitmasks */
WASM_EXPORT DWORD dd_pack_rgba(
    BYTE r, BYTE g, BYTE b, BYTE a,
    DWORD rMask, DWORD gMask, DWORD bMask, DWORD aMask
) {
    DWORD out = 0u;
    DWORD bits, shift;

    if (rMask != 0u) {
        bits = dd_mask_bits(rMask);
        shift = dd_mask_shift(rMask);
        out |= (((DWORD)r >> (8u - bits)) << shift) & rMask;
    }
    if (gMask != 0u) {
        bits = dd_mask_bits(gMask);
        shift = dd_mask_shift(gMask);
        out |= (((DWORD)g >> (8u - bits)) << shift) & gMask;
    }
    if (bMask != 0u) {
        bits = dd_mask_bits(bMask);
        shift = dd_mask_shift(bMask);
        out |= (((DWORD)b >> (8u - bits)) << shift) & bMask;
    }
    if (aMask != 0u) {
        bits = dd_mask_bits(aMask);
        shift = dd_mask_shift(aMask);
        out |= (((DWORD)a >> (8u - bits)) << shift) & aMask;
    }
    return out;
}

/* Ported from ddcsurf.c: pixel format validation rules */
WASM_EXPORT HRESULT dd_validate_pixel_format(
    DWORD pfFlags,
    DWORD fourcc,
    DWORD bpp,
    DWORD rMask,
    DWORD gMask,
    DWORD bMask,
    DWORD aMask,
    DWORD width,
    DWORD height
) {
    if (pfFlags == 0u) {
        return DDERR_INVALIDPIXELFORMAT;
    }

    if (!(pfFlags & DDPF_FOURCC)) {
        if (dd_get_bytes_from_pixels(1u, bpp) == 0u) {
            return DDERR_INVALIDPIXELFORMAT;
        }
        if ((pfFlags & DDPF_RGB) && (pfFlags & DDPF_YUV)) {
            return DDERR_INVALIDPIXELFORMAT;
        }
        if (pfFlags & DDPF_ALPHA) {
            DWORD forbidden = DDPF_ALPHAPIXELS | DDPF_FOURCC |
                              DDPF_PALETTEINDEXED1 | DDPF_PALETTEINDEXED2 |
                              DDPF_PALETTEINDEXED4 | DDPF_PALETTEINDEXED8 |
                              DDPF_RGB | DDPF_YUV | DDPF_ZBUFFER |
                              DDPF_ZPIXELS | DDPF_STENCILBUFFER | DDPF_LUMINANCE;
            if (pfFlags & forbidden) {
                return DDERR_INVALIDPARAMS;
            }
        }
        if (pfFlags & DDPF_LUMINANCE) {
            if (pfFlags & ~(DDPF_LUMINANCE | DDPF_ALPHAPIXELS)) {
                return DDERR_INVALIDPIXELFORMAT;
            }
        }
        if (pfFlags & DDPF_BUMPDUDV) {
            if (pfFlags & ~(DDPF_BUMPDUDV | DDPF_BUMPLUMINANCE)) {
                return DDERR_INVALIDPIXELFORMAT;
            }
        }
        if (pfFlags & DDPF_PALETTEINDEXED8) {
            if (pfFlags & (DDPF_PALETTEINDEXED1 | DDPF_PALETTEINDEXED2 |
                           DDPF_PALETTEINDEXED4 | DDPF_PALETTEINDEXEDTO8)) {
                return DDERR_INVALIDPIXELFORMAT;
            }
        }
        if (pfFlags & DDPF_ZPIXELS) {
            if (aMask == 0u) {
                return DDERR_INVALIDPIXELFORMAT;
            }
            if (pfFlags & (DDPF_ALPHAPIXELS | DDPF_ALPHA | DDPF_ZBUFFER)) {
                return DDERR_INVALIDPIXELFORMAT;
            }
        }
        if (pfFlags & DDPF_RGB) {
            if (!(pfFlags & (DDPF_PALETTEINDEXED1 | DDPF_PALETTEINDEXED2 |
                             DDPF_PALETTEINDEXED4 | DDPF_PALETTEINDEXED8))) {
                if ((rMask | gMask | bMask) == 0u) {
                    return DDERR_INVALIDPIXELFORMAT;
                }
                if ((rMask & gMask) || (rMask & bMask) || (gMask & bMask)) {
                    return DDERR_INVALIDPIXELFORMAT;
                }
            }
        }
    } else {
        if (dd_is_dxt_fourcc(fourcc)) {
            if (((width | height) & 3u) != 0u) {
                return DDERR_INVALIDPARAMS;
            }
        }
    }

    return DD_OK;
}

/* Ported from misc.c: IsDifferentPixelFormat */
WASM_EXPORT BOOL dd_is_different_pixel_format(
    DWORD flags1, DWORD fourcc1, DWORD bpp1, DWORD r1, DWORD g1, DWORD b1, DWORD a1,
    DWORD flags2, DWORD fourcc2, DWORD bpp2, DWORD r2, DWORD g2, DWORD b2, DWORD a2
) {
    if (flags1 != flags2) {
        return TRUE;
    }
    if (!(flags1 & (DDPF_YUV | DDPF_FOURCC))) {
        if (bpp1 != bpp2) {
            return TRUE;
        }
    }
    if (flags1 & DDPF_RGB) {
        if (r1 != r2 || g1 != g2 || b1 != b2 || a1 != a2) {
            return TRUE;
        }
    }
    if (flags1 & DDPF_YUV) {
        if (fourcc1 != fourcc2 || bpp1 != bpp2 || r1 != r2 || g1 != g2 || b1 != b2 || a1 != a2) {
            return TRUE;
        }
    } else if (flags1 & DDPF_FOURCC) {
        if (fourcc1 != fourcc2) {
            return TRUE;
        }
    }
    if (flags1 & DDPF_ZPIXELS) {
        if (a1 != a2) {
            return TRUE;
        }
    }
    return FALSE;
}

/* ============================================================================
 * 2. DirectDraw Object Lifecycle & GetCaps (ddraw.c)
 * ============================================================================ */

WASM_EXPORT int32_t dd_create(void) {
    int32_t i;
    for (i = 0; i < MAX_DD_OBJECTS; i++) {
        if (!g_dd[i].used) {
            dd_zero_bytes(&g_dd[i], (DWORD)sizeof(DD_OBJECT));
            g_dd[i].used = TRUE;
            g_dd[i].refCount = 1u;
            g_dd[i].coopLevel = DDSCL_NORMAL;
            g_dd[i].curWidth = 800u;
            g_dd[i].curHeight = 600u;
            g_dd[i].curBpp = 32u;
            g_dd[i].curRefresh = 60u;
            g_dd[i].origWidth = 800u;
            g_dd[i].origHeight = 600u;
            g_dd[i].origBpp = 32u;
            g_dd[i].origRefresh = 60u;
            g_dd[i].alignOffscreen = 4u;
            g_dd[i].alignOverlay = 4u;
            g_dd[i].alignTexture = 4u;
            g_dd[i].alignZBuffer = 4u;
            g_dd[i].alignAlpha = 4u;
            return i;
        }
    }
    return -1;
}

WASM_EXPORT DWORD dd_addref(int32_t ddHandle) {
    if (!dd_valid_obj(ddHandle)) {
        return 0u;
    }
    g_dd[ddHandle].refCount++;
    return g_dd[ddHandle].refCount;
}

WASM_EXPORT DWORD dd_release(int32_t ddHandle) {
    if (!dd_valid_obj(ddHandle)) {
        return 0u;
    }
    if (g_dd[ddHandle].refCount > 0u) {
        g_dd[ddHandle].refCount--;
    }
    if (g_dd[ddHandle].refCount == 0u) {
        g_dd[ddHandle].used = FALSE;
        return 0u;
    }
    return g_dd[ddHandle].refCount;
}

WASM_EXPORT DWORD dd_get_refcount(int32_t ddHandle) {
    if (!dd_valid_obj(ddHandle)) {
        return 0u;
    }
    return g_dd[ddHandle].refCount;
}

WASM_EXPORT HRESULT dd_set_cooperative_level(int32_t ddHandle, HWND_ID hwnd, DWORD flags) {
    if (!dd_valid_obj(ddHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if ((flags & DDSCL_EXCLUSIVE) && !(flags & DDSCL_FULLSCREEN)) {
        return DDERR_INVALIDPARAMS;
    }
    if ((flags & DDSCL_FULLSCREEN) && (flags & DDSCL_NORMAL)) {
        return DDERR_INVALIDPARAMS;
    }
    if ((flags & DDSCL_EXCLUSIVE) && hwnd == 0u) {
        return DDERR_NOHWND;
    }
    g_dd[ddHandle].hwnd = hwnd;
    g_dd[ddHandle].coopLevel = flags;
    return DD_OK;
}

WASM_EXPORT DWORD dd_get_cooperative_level(int32_t ddHandle) {
    if (!dd_valid_obj(ddHandle)) {
        return 0u;
    }
    return g_dd[ddHandle].coopLevel;
}

/* Query caps field by index (0=dwCaps, 1=dwCKeyCaps, 2=dwFXCaps, 3=dwPalCaps,
 * 4=dwVidMemTotal, 5=dwVidMemFree, 6=dwAlignBoundarySrc, 7=dwAlignSizeSrc) */
WASM_EXPORT DWORD dd_get_caps_field(int32_t ddHandle, DWORD fieldIndex) {
    DWORD used = 0u;
    if (!dd_valid_obj(ddHandle)) {
        return 0u;
    }
    used = g_dd[ddHandle].vidMemUsed;
    switch (fieldIndex) {
    case 0u: /* dwCaps */
        return DDCAPS_BLT | DDCAPS_BLTFOURCC | DDCAPS_BLTSTRETCH |
               DDCAPS_GDI | DDCAPS_PALETTE | DDCAPS_COLORKEY |
               DDCAPS_BLTCOLORFILL | DDCAPS_CANBLTSYSMEM;
    case 1u: /* dwCKeyCaps */
        return DDCKEYCAPS_DESTBLT | DDCKEYCAPS_DESTBLTCLRSPACE |
               DDCKEYCAPS_SRCBLT | DDCKEYCAPS_SRCBLTCLRSPACE;
    case 2u: /* dwFXCaps */
        return DDFXCAPS_BLTMIRRORLEFTRIGHT | DDFXCAPS_BLTMIRRORUPDOWN |
               DDFXCAPS_BLTSHRINKX | DDFXCAPS_BLTSHRINKY |
               DDFXCAPS_BLTSTRETCHX | DDFXCAPS_BLTSTRETCHY;
    case 3u: /* dwPalCaps */
        return DDPCAPS_4BIT | DDPCAPS_8BIT | DDPCAPS_8BITENTRIES |
               DDPCAPS_PRIMARYSURFACE | DDPCAPS_ALLOW256;
    case 4u: /* dwVidMemTotal */
        return DD_VIDMEM_TOTAL;
    case 5u: /* dwVidMemFree */
        return (used < DD_VIDMEM_TOTAL) ? (DD_VIDMEM_TOTAL - used) : 0u;
    case 6u: /* dwAlignStrideAlign */
        return g_dd[ddHandle].alignOffscreen;
    case 7u: /* dwMaxVisibleOverlays */
        return 0u;
    default:
        return 0u;
    }
}

WASM_EXPORT DWORD dd_get_fourcc_count(void) {
    return NUM_FOURCC_CODES;
}

WASM_EXPORT DWORD dd_get_fourcc_at(DWORD index) {
    if (index >= NUM_FOURCC_CODES) {
        return 0u;
    }
    return g_fourcc_codes[index];
}

/* ============================================================================
 * 3. Display Modes (ddmode.c)
 * ============================================================================ */

WASM_EXPORT DWORD dd_get_display_mode_count(void) {
    return NUM_DISPLAY_MODES;
}

WASM_EXPORT DWORD dd_get_display_mode_info(DWORD index, DWORD field) {
    if (index >= NUM_DISPLAY_MODES) {
        return 0u;
    }
    switch (field) {
    case 0u: return g_modes[index].dwWidth;
    case 1u: return g_modes[index].dwHeight;
    case 2u: return g_modes[index].dwBpp;
    case 3u: return g_modes[index].dwRefreshRate;
    case 4u: return g_modes[index].dwRMask;
    case 5u: return g_modes[index].dwGMask;
    case 6u: return g_modes[index].dwBMask;
    default: return 0u;
    }
}

WASM_EXPORT int32_t dd_find_display_mode(DWORD width, DWORD height, DWORD bpp, DWORD refreshRate) {
    DWORD i;
    for (i = 0u; i < NUM_DISPLAY_MODES; i++) {
        if (g_modes[i].dwWidth == width &&
            g_modes[i].dwHeight == height &&
            g_modes[i].dwBpp == bpp) {
            if (refreshRate == 0u || g_modes[i].dwRefreshRate == refreshRate) {
                return (int32_t)i;
            }
        }
    }
    return -1;
}

WASM_EXPORT HRESULT dd_set_display_mode(int32_t ddHandle, DWORD width, DWORD height, DWORD bpp, DWORD refreshRate) {
    int32_t idx;
    if (!dd_valid_obj(ddHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (!(g_dd[ddHandle].coopLevel & DDSCL_EXCLUSIVE)) {
        return DDERR_NOEXCLUSIVEMODE;
    }
    idx = dd_find_display_mode(width, height, bpp, refreshRate);
    if (idx < 0) {
        return DDERR_INVALIDMODE;
    }
    g_dd[ddHandle].curWidth = g_modes[idx].dwWidth;
    g_dd[ddHandle].curHeight = g_modes[idx].dwHeight;
    g_dd[ddHandle].curBpp = g_modes[idx].dwBpp;
    g_dd[ddHandle].curRefresh = g_modes[idx].dwRefreshRate;
    g_dd[ddHandle].modeChanged = 1u;
    return DD_OK;
}

WASM_EXPORT HRESULT dd_restore_display_mode(int32_t ddHandle) {
    if (!dd_valid_obj(ddHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    g_dd[ddHandle].curWidth = g_dd[ddHandle].origWidth;
    g_dd[ddHandle].curHeight = g_dd[ddHandle].origHeight;
    g_dd[ddHandle].curBpp = g_dd[ddHandle].origBpp;
    g_dd[ddHandle].curRefresh = g_dd[ddHandle].origRefresh;
    g_dd[ddHandle].modeChanged = 0u;
    return DD_OK;
}

WASM_EXPORT DWORD dd_get_display_mode_field(int32_t ddHandle, DWORD field) {
    if (!dd_valid_obj(ddHandle)) {
        return 0u;
    }
    switch (field) {
    case 0u: return g_dd[ddHandle].curWidth;
    case 1u: return g_dd[ddHandle].curHeight;
    case 2u: return g_dd[ddHandle].curBpp;
    case 3u: return g_dd[ddHandle].curRefresh;
    case 4u: return g_dd[ddHandle].modeChanged;
    default: return 0u;
    }
}

/* ============================================================================
 * 4. Palette Lifecycle (ddpal.c)
 * ============================================================================ */

static DWORD dd_palette_entry_count(DWORD caps) {
    if (caps & DDPCAPS_8BIT) return 256u;
    if (caps & DDPCAPS_4BIT) return 16u;
    if (caps & DDPCAPS_2BIT) return 4u;
    if (caps & DDPCAPS_1BIT) return 2u;
    return 0u;
}

WASM_EXPORT int32_t dd_create_palette(int32_t ddHandle, DWORD caps) {
    DWORD count;
    int32_t i;
    if (!dd_valid_obj(ddHandle)) {
        return -1;
    }
    count = dd_palette_entry_count(caps);
    if (count == 0u) {
        return -1;
    }
    for (i = 0; i < MAX_PALETTES; i++) {
        if (!g_pal[i].used) {
            dd_zero_bytes(&g_pal[i], (DWORD)sizeof(DD_PALETTE));
            g_pal[i].used = TRUE;
            g_pal[i].refCount = 1u;
            g_pal[i].ddHandle = (DWORD)ddHandle;
            g_pal[i].dwCaps = caps;
            g_pal[i].entryCount = count;
            return i;
        }
    }
    return -1;
}

WASM_EXPORT DWORD dd_palette_addref(int32_t palHandle) {
    if (!dd_valid_pal(palHandle)) {
        return 0u;
    }
    g_pal[palHandle].refCount++;
    return g_pal[palHandle].refCount;
}

WASM_EXPORT DWORD dd_palette_release(int32_t palHandle) {
    if (!dd_valid_pal(palHandle)) {
        return 0u;
    }
    if (g_pal[palHandle].refCount > 0u) {
        g_pal[palHandle].refCount--;
    }
    if (g_pal[palHandle].refCount == 0u) {
        g_pal[palHandle].used = FALSE;
        return 0u;
    }
    return g_pal[palHandle].refCount;
}

WASM_EXPORT DWORD dd_palette_get_caps(int32_t palHandle) {
    if (!dd_valid_pal(palHandle)) {
        return 0u;
    }
    return g_pal[palHandle].dwCaps;
}

WASM_EXPORT HRESULT dd_palette_set_entry(int32_t palHandle, DWORD index, BYTE r, BYTE g, BYTE b, BYTE flags) {
    if (!dd_valid_pal(palHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (index >= g_pal[palHandle].entryCount) {
        return DDERR_INVALIDPARAMS;
    }
    g_pal[palHandle].entries[index].peRed = r;
    g_pal[palHandle].entries[index].peGreen = g;
    g_pal[palHandle].entries[index].peBlue = b;
    g_pal[palHandle].entries[index].peFlags = flags;
    return DD_OK;
}

WASM_EXPORT DWORD dd_palette_get_entry(int32_t palHandle, DWORD index) {
    const DD_PALETTEENTRY *e;
    if (!dd_valid_pal(palHandle) || index >= g_pal[palHandle].entryCount) {
        return 0u;
    }
    e = &g_pal[palHandle].entries[index];
    return (DWORD)e->peRed | ((DWORD)e->peGreen << 8) |
           ((DWORD)e->peBlue << 16) | ((DWORD)e->peFlags << 24);
}

WASM_EXPORT BOOL dd_palette_is_equal(int32_t palA, int32_t palB) {
    DWORD i;
    if (!dd_valid_pal(palA) || !dd_valid_pal(palB)) {
        return FALSE;
    }
    if (g_pal[palA].entryCount != g_pal[palB].entryCount) {
        return FALSE;
    }
    for (i = 0u; i < g_pal[palA].entryCount; i++) {
        if (g_pal[palA].entries[i].peRed != g_pal[palB].entries[i].peRed ||
            g_pal[palA].entries[i].peGreen != g_pal[palB].entries[i].peGreen ||
            g_pal[palA].entries[i].peBlue != g_pal[palB].entries[i].peBlue ||
            g_pal[palA].entries[i].peFlags != g_pal[palB].entries[i].peFlags) {
            return FALSE;
        }
    }
    return TRUE;
}

/* ============================================================================
 * 5. Clipper Lifecycle & Clip List (ddclip.c)
 * ============================================================================ */

WASM_EXPORT int32_t dd_create_clipper(int32_t ddHandle) {
    int32_t i;
    for (i = 0; i < MAX_CLIPPERS; i++) {
        if (!g_clip[i].used) {
            dd_zero_bytes(&g_clip[i], (DWORD)sizeof(DD_CLIPPER));
            g_clip[i].used = TRUE;
            g_clip[i].refCount = 1u;
            g_clip[i].ddHandle = (ddHandle >= 0) ? (DWORD)ddHandle : 0u;
            return i;
        }
    }
    return -1;
}

WASM_EXPORT DWORD dd_clipper_addref(int32_t clipHandle) {
    if (!dd_valid_clip(clipHandle)) {
        return 0u;
    }
    g_clip[clipHandle].refCount++;
    return g_clip[clipHandle].refCount;
}

WASM_EXPORT DWORD dd_clipper_release(int32_t clipHandle) {
    if (!dd_valid_clip(clipHandle)) {
        return 0u;
    }
    if (g_clip[clipHandle].refCount > 0u) {
        g_clip[clipHandle].refCount--;
    }
    if (g_clip[clipHandle].refCount == 0u) {
        g_clip[clipHandle].used = FALSE;
        return 0u;
    }
    return g_clip[clipHandle].refCount;
}

WASM_EXPORT HRESULT dd_clipper_set_hwnd(int32_t clipHandle, HWND_ID hwnd) {
    if (!dd_valid_clip(clipHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    g_clip[clipHandle].hwnd = hwnd;
    g_clip[clipHandle].changed = TRUE;
    return DD_OK;
}

WASM_EXPORT HWND_ID dd_clipper_get_hwnd(int32_t clipHandle) {
    if (!dd_valid_clip(clipHandle)) {
        return 0u;
    }
    return g_clip[clipHandle].hwnd;
}

WASM_EXPORT HRESULT dd_clipper_clear_rects(int32_t clipHandle) {
    if (!dd_valid_clip(clipHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (g_clip[clipHandle].hwnd != 0u) {
        return DDERR_CLIPPERISUSINGHWND;
    }
    g_clip[clipHandle].rectCount = 0u;
    g_clip[clipHandle].changed = TRUE;
    return DD_OK;
}

WASM_EXPORT HRESULT dd_clipper_add_rect(int32_t clipHandle, LONG left, LONG top, LONG right, LONG bottom) {
    DWORD idx;
    if (!dd_valid_clip(clipHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (g_clip[clipHandle].hwnd != 0u) {
        return DDERR_CLIPPERISUSINGHWND;
    }
    if (right <= left || bottom <= top) {
        return DDERR_INVALIDCLIPLIST;
    }
    if (g_clip[clipHandle].rectCount >= MAX_CLIP_RECTS) {
        return DDERR_OUTOFMEMORY;
    }
    idx = g_clip[clipHandle].rectCount++;
    g_clip[clipHandle].rects[idx].left = left;
    g_clip[clipHandle].rects[idx].top = top;
    g_clip[clipHandle].rects[idx].right = right;
    g_clip[clipHandle].rects[idx].bottom = bottom;
    g_clip[clipHandle].changed = TRUE;
    return DD_OK;
}

WASM_EXPORT DWORD dd_clipper_get_rect_count(int32_t clipHandle) {
    if (!dd_valid_clip(clipHandle)) {
        return 0u;
    }
    return g_clip[clipHandle].rectCount;
}

WASM_EXPORT LONG dd_clipper_get_rect_field(int32_t clipHandle, DWORD index, DWORD field) {
    if (!dd_valid_clip(clipHandle) || index >= g_clip[clipHandle].rectCount) {
        return 0;
    }
    switch (field) {
    case 0u: return g_clip[clipHandle].rects[index].left;
    case 1u: return g_clip[clipHandle].rects[index].top;
    case 2u: return g_clip[clipHandle].rects[index].right;
    case 3u: return g_clip[clipHandle].rects[index].bottom;
    default: return 0;
    }
}

WASM_EXPORT BOOL dd_clipper_is_changed(int32_t clipHandle) {
    if (!dd_valid_clip(clipHandle)) {
        return FALSE;
    }
    return g_clip[clipHandle].changed;
}

/* ============================================================================
 * 6. Color Key Validation (ddsckey.c)
 * ============================================================================ */

WASM_EXPORT HRESULT dd_check_color_key(int32_t ddHandle, DWORD flags, DWORD lowVal, DWORD highVal) {
    DWORD ckCaps;
    BOOL colorSpace;
    if (!dd_valid_obj(ddHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (lowVal > highVal) {
        return DDERR_INVALIDPARAMS;
    }
    ckCaps = dd_get_caps_field(ddHandle, 1u);
    colorSpace = (lowVal != highVal) ? TRUE : FALSE;

    if (flags & DDCKEY_DESTOVERLAY) {
        if (flags & (DDCKEY_DESTBLT | DDCKEY_SRCOVERLAY | DDCKEY_SRCBLT)) {
            return DDERR_INVALIDPARAMS;
        }
        return (ckCaps & DDCKEYCAPS_DESTOVERLAY) ? DD_OK : DDERR_UNSUPPORTED;
    }
    if (flags & DDCKEY_DESTBLT) {
        if (flags & (DDCKEY_SRCOVERLAY | DDCKEY_SRCBLT)) {
            return DDERR_INVALIDPARAMS;
        }
        if (colorSpace) {
            return (ckCaps & DDCKEYCAPS_DESTBLTCLRSPACE) ? DD_OK : DDERR_UNSUPPORTED;
        }
        return (ckCaps & DDCKEYCAPS_DESTBLT) ? DD_OK : DDERR_UNSUPPORTED;
    }
    if (flags & DDCKEY_SRCOVERLAY) {
        if (flags & DDCKEY_SRCBLT) {
            return DDERR_INVALIDPARAMS;
        }
        return (ckCaps & DDCKEYCAPS_SRCOVERLAY) ? DD_OK : DDERR_UNSUPPORTED;
    }
    if (flags & DDCKEY_SRCBLT) {
        if (colorSpace) {
            return (ckCaps & DDCKEYCAPS_SRCBLTCLRSPACE) ? DD_OK : DDERR_UNSUPPORTED;
        }
        return (ckCaps & DDCKEYCAPS_SRCBLT) ? DD_OK : DDERR_UNSUPPORTED;
    }
    return DDERR_INVALIDPARAMS;
}

WASM_EXPORT BOOL dd_color_key_match(DWORD pixel, DWORD lowVal, DWORD highVal) {
    return (pixel >= lowVal && pixel <= highVal) ? TRUE : FALSE;
}

/* ============================================================================
 * 7. Surface Lifecycle, Flip Chain & Lock/Unlock (ddsurf.c)
 * ============================================================================ */

static int32_t dd_alloc_surface_slot(void) {
    int32_t i;
    for (i = 0; i < MAX_SURFACES; i++) {
        if (!g_surf[i].used) {
            return i;
        }
    }
    return -1;
}

static void dd_init_surface_slot(
    int32_t slot,
    int32_t ddHandle,
    DWORD caps,
    DWORD width,
    DWORD height,
    const DD_PIXELFORMAT *pf,
    DWORD pitch,
    DWORD byteSize,
    BOOL allocPixels
) {
    DD_SURFACE *s = &g_surf[slot];
    dd_zero_bytes(s, (DWORD)sizeof(DD_SURFACE));
    s->used = TRUE;
    s->refCount = 1u;
    s->ddHandle = (DWORD)ddHandle;
    s->dwCaps = caps;
    s->dwWidth = width;
    s->dwHeight = height;
    s->lPitch = pitch;
    s->dwLinearSize = (pf->dwFlags & DDPF_FOURCC) ? byteSize : 0u;
    s->dwByteSize = byteSize;
    dd_copy_pf(&s->pf, pf);
    s->paletteHandle = -1;
    s->clipperHandle = -1;
    s->nextFlip = -1;
    s->chainRoot = -1;
    s->isPrimary = (caps & DDSCAPS_PRIMARYSURFACE) ? TRUE : FALSE;
    s->isLost = FALSE;
    s->isLocked = FALSE;

    if (allocPixels && byteSize > 0u && g_arena_bump + byteSize <= PIXEL_ARENA_BYTES) {
        s->pixelOffset = g_arena_bump;
        g_arena_bump += byteSize;
        dd_zero_bytes(&g_pixel_arena[s->pixelOffset], byteSize);
        s->hasPixels = TRUE;
    } else {
        s->pixelOffset = 0u;
        s->hasPixels = FALSE;
    }
}

WASM_EXPORT int32_t dd_create_surface(
    int32_t ddHandle,
    DWORD caps,
    DWORD width,
    DWORD height,
    DWORD pfFlags,
    DWORD fourcc,
    DWORD bpp,
    DWORD rMask,
    DWORD gMask,
    DWORD bMask,
    DWORD aMask
) {
    DD_PIXELFORMAT pf;
    DWORD pitch, byteSize;
    int32_t slot, i;

    if (!dd_valid_obj(ddHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (caps & DDSCAPS_PRIMARYSURFACE) {
        for (i = 0; i < MAX_SURFACES; i++) {
            if (g_surf[i].used && g_surf[i].ddHandle == (DWORD)ddHandle && g_surf[i].isPrimary) {
                return DDERR_PRIMARYSURFACEALREADYEXISTS;
            }
        }
        if (width == 0u) width = g_dd[ddHandle].curWidth;
        if (height == 0u) height = g_dd[ddHandle].curHeight;
        if (pfFlags == 0u) {
            bpp = g_dd[ddHandle].curBpp;
            if (bpp == 8u) {
                pfFlags = DDPF_RGB | DDPF_PALETTEINDEXED8;
                rMask = gMask = bMask = aMask = 0u;
            } else if (bpp == 16u) {
                pfFlags = DDPF_RGB;
                rMask = 0xF800u; gMask = 0x07E0u; bMask = 0x001Fu; aMask = 0u;
            } else {
                pfFlags = DDPF_RGB;
                rMask = 0x00FF0000u; gMask = 0x0000FF00u; bMask = 0x000000FFu; aMask = 0u;
            }
        }
    }

    if (width == 0u || height == 0u) {
        return DDERR_INVALIDPARAMS;
    }
    if (width > MAX_SURFACE_DIM) {
        return DDERR_TOOBIGWIDTH;
    }
    if (height > MAX_SURFACE_DIM) {
        return DDERR_TOOBIGHEIGHT;
    }
    if ((caps & DDSCAPS_FLIP) && !(caps & DDSCAPS_COMPLEX)) {
        return DDERR_DDSCAPSCOMPLEXREQUIRED;
    }

    if (dd_validate_pixel_format(pfFlags, fourcc, bpp, rMask, gMask, bMask, aMask, width, height) != DD_OK) {
        return DDERR_INVALIDPIXELFORMAT;
    }

    pf.dwSize = (DWORD)sizeof(DD_PIXELFORMAT);
    pf.dwFlags = pfFlags;
    pf.dwFourCC = fourcc;
    pf.dwBitCount = bpp;
    pf.dwRBitMask = rMask;
    pf.dwGBitMask = gMask;
    pf.dwBBitMask = bMask;
    pf.dwABitMask = aMask;

    pitch = (pfFlags & DDPF_FOURCC) ? 0u : dd_compute_pitch(ddHandle, caps, width, bpp);
    byteSize = dd_compute_surface_bytes(width, height, pitch, pfFlags, fourcc, bpp);
    if (byteSize == 0u) {
        return DDERR_INVALIDPIXELFORMAT;
    }
    if (!(caps & DDSCAPS_SYSTEMMEMORY)) {
        if (g_dd[ddHandle].vidMemUsed + byteSize > DD_VIDMEM_TOTAL) {
            return DDERR_OUTOFVIDEOMEMORY;
        }
    }

    slot = dd_alloc_surface_slot();
    if (slot < 0) {
        return DDERR_OUTOFMEMORY;
    }

    dd_init_surface_slot(slot, ddHandle, caps, width, height, &pf, pitch, byteSize, TRUE);
    if (!(caps & DDSCAPS_SYSTEMMEMORY)) {
        g_dd[ddHandle].vidMemUsed += byteSize;
    }
    return slot;
}

/* Create a primary/flippable chain with backBufferCount attached back buffers */
WASM_EXPORT int32_t dd_create_flip_chain(
    int32_t ddHandle,
    DWORD width,
    DWORD height,
    DWORD bpp,
    DWORD backBufferCount
) {
    DWORD pfFlags, rMask, gMask, bMask;
    int32_t chain[MAX_FLIP_CHAIN];
    DWORD total = backBufferCount + 1u;
    DWORD i;

    if (!dd_valid_obj(ddHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (backBufferCount == 0u || total > MAX_FLIP_CHAIN) {
        return DDERR_INVALIDPARAMS;
    }
    if (bpp == 8u) {
        pfFlags = DDPF_RGB | DDPF_PALETTEINDEXED8;
        rMask = gMask = bMask = 0u;
    } else if (bpp == 16u) {
        pfFlags = DDPF_RGB;
        rMask = 0xF800u; gMask = 0x07E0u; bMask = 0x001Fu;
    } else if (bpp == 32u) {
        pfFlags = DDPF_RGB;
        rMask = 0x00FF0000u; gMask = 0x0000FF00u; bMask = 0x000000FFu;
    } else {
        return DDERR_INVALIDPIXELFORMAT;
    }

    chain[0] = dd_create_surface(
        ddHandle,
        DDSCAPS_PRIMARYSURFACE | DDSCAPS_FLIP | DDSCAPS_COMPLEX | DDSCAPS_FRONTBUFFER | DDSCAPS_VIDEOMEMORY,
        width, height, pfFlags, 0u, bpp, rMask, gMask, bMask, 0u
    );
    if (chain[0] < 0) {
        return chain[0];
    }

    for (i = 1u; i < total; i++) {
        chain[i] = dd_create_surface(
            ddHandle,
            DDSCAPS_BACKBUFFER | DDSCAPS_FLIP | DDSCAPS_COMPLEX | DDSCAPS_VIDEOMEMORY,
            width, height, pfFlags, 0u, bpp, rMask, gMask, bMask, 0u
        );
        if (chain[i] < 0) {
            return chain[i];
        }
    }

    for (i = 0u; i < total; i++) {
        g_surf[chain[i]].nextFlip = chain[(i + 1u) % total];
        g_surf[chain[i]].chainRoot = chain[0];
    }
    return chain[0];
}

WASM_EXPORT DWORD dd_surface_addref(int32_t surfHandle) {
    if (!dd_valid_surf(surfHandle)) {
        return 0u;
    }
    g_surf[surfHandle].refCount++;
    return g_surf[surfHandle].refCount;
}

WASM_EXPORT DWORD dd_surface_release(int32_t surfHandle) {
    DD_SURFACE *s;
    if (!dd_valid_surf(surfHandle)) {
        return 0u;
    }
    s = &g_surf[surfHandle];
    if (s->refCount > 0u) {
        s->refCount--;
    }
    if (s->refCount == 0u) {
        if (!(s->dwCaps & DDSCAPS_SYSTEMMEMORY) && dd_valid_obj((int32_t)s->ddHandle)) {
            if (g_dd[s->ddHandle].vidMemUsed >= s->dwByteSize) {
                g_dd[s->ddHandle].vidMemUsed -= s->dwByteSize;
            }
        }
        s->used = FALSE;
        return 0u;
    }
    return s->refCount;
}

WASM_EXPORT DWORD dd_surface_get_field(int32_t surfHandle, DWORD field) {
    const DD_SURFACE *s;
    if (!dd_valid_surf(surfHandle)) {
        return 0u;
    }
    s = &g_surf[surfHandle];
    switch (field) {
    case 0u: return s->dwWidth;
    case 1u: return s->dwHeight;
    case 2u: return s->lPitch;
    case 3u: return s->dwByteSize;
    case 4u: return s->dwCaps;
    case 5u: return s->pf.dwFlags;
    case 6u: return s->pf.dwFourCC;
    case 7u: return s->pf.dwBitCount;
    case 8u: return s->isLocked ? 1u : 0u;
    case 9u: return s->isLost ? 1u : 0u;
    case 10u: return s->pixelOffset;
    case 11u: return s->hasPixels ? 1u : 0u;
    case 12u: return s->refCount;
    default: return 0u;
    }
}

WASM_EXPORT int32_t dd_surface_get_attached_backbuffer(int32_t surfHandle) {
    if (!dd_valid_surf(surfHandle)) {
        return -1;
    }
    return g_surf[surfHandle].nextFlip;
}

/* Rotate pixel buffer offsets and linear sizes along the flip chain */
WASM_EXPORT HRESULT dd_surface_flip(int32_t surfHandle, DWORD flags) {
    int32_t cur, next;
    DWORD savedOffset;
    BOOL savedHasPixels;
    (void)flags;

    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (g_surf[surfHandle].isLost) {
        return DDERR_SURFACELOST;
    }
    if (!(g_surf[surfHandle].dwCaps & DDSCAPS_FLIP) || g_surf[surfHandle].nextFlip < 0) {
        return DDERR_NOTFLIPPABLE;
    }
    cur = surfHandle;
    do {
        if (g_surf[cur].isLocked) {
            return DDERR_SURFACEBUSY;
        }
        cur = g_surf[cur].nextFlip;
    } while (cur >= 0 && cur != surfHandle);

    /* Rotate pixel buffers so front receives back1, back1 receives back2, ... */
    cur = surfHandle;
    savedOffset = g_surf[cur].pixelOffset;
    savedHasPixels = g_surf[cur].hasPixels;
    for (;;) {
        next = g_surf[cur].nextFlip;
        if (next == surfHandle) {
            g_surf[cur].pixelOffset = savedOffset;
            g_surf[cur].hasPixels = savedHasPixels;
            break;
        }
        g_surf[cur].pixelOffset = g_surf[next].pixelOffset;
        g_surf[cur].hasPixels = g_surf[next].hasPixels;
        cur = next;
    }
    return DD_OK;
}

WASM_EXPORT HRESULT dd_surface_set_lost(int32_t surfHandle, BOOL lost) {
    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    g_surf[surfHandle].isLost = lost ? TRUE : FALSE;
    return DD_OK;
}

WASM_EXPORT HRESULT dd_surface_is_lost(int32_t surfHandle) {
    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    return g_surf[surfHandle].isLost ? DDERR_SURFACELOST : DD_OK;
}

WASM_EXPORT HRESULT dd_surface_restore(int32_t surfHandle) {
    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (g_surf[surfHandle].isLocked) {
        return DDERR_SURFACEBUSY;
    }
    g_surf[surfHandle].isLost = FALSE;
    return DD_OK;
}

WASM_EXPORT HRESULT dd_surface_lock(int32_t surfHandle, DWORD flags, LONG left, LONG top, LONG right, LONG bottom) {
    DD_SURFACE *s;
    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    s = &g_surf[surfHandle];
    if (s->isLost) {
        return DDERR_SURFACELOST;
    }
    if (s->isLocked) {
        return DDERR_SURFACEBUSY;
    }
    if (left == 0 && top == 0 && right == 0 && bottom == 0) {
        s->lockRect.left = 0;
        s->lockRect.top = 0;
        s->lockRect.right = (LONG)s->dwWidth;
        s->lockRect.bottom = (LONG)s->dwHeight;
    } else {
        if (left < 0 || top < 0 || right <= left || bottom <= top ||
            right > (LONG)s->dwWidth || bottom > (LONG)s->dwHeight) {
            return DDERR_INVALIDRECT;
        }
        s->lockRect.left = left;
        s->lockRect.top = top;
        s->lockRect.right = right;
        s->lockRect.bottom = bottom;
    }
    s->isLocked = TRUE;
    s->lockFlags = flags;
    return DD_OK;
}

WASM_EXPORT HRESULT dd_surface_unlock(int32_t surfHandle) {
    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (!g_surf[surfHandle].isLocked) {
        return DDERR_NOTLOCKED;
    }
    g_surf[surfHandle].isLocked = FALSE;
    g_surf[surfHandle].lockFlags = 0u;
    return DD_OK;
}

WASM_EXPORT HRESULT dd_surface_set_palette(int32_t surfHandle, int32_t palHandle) {
    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (!(g_surf[surfHandle].pf.dwFlags & (DDPF_PALETTEINDEXED1 | DDPF_PALETTEINDEXED2 |
                                           DDPF_PALETTEINDEXED4 | DDPF_PALETTEINDEXED8))) {
        return DDERR_NOTPALETTIZED;
    }
    if (palHandle >= 0 && !dd_valid_pal(palHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    g_surf[surfHandle].paletteHandle = palHandle;
    return DD_OK;
}

WASM_EXPORT int32_t dd_surface_get_palette(int32_t surfHandle) {
    if (!dd_valid_surf(surfHandle)) {
        return -1;
    }
    return g_surf[surfHandle].paletteHandle;
}

WASM_EXPORT HRESULT dd_surface_set_clipper(int32_t surfHandle, int32_t clipHandle) {
    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (clipHandle >= 0 && !dd_valid_clip(clipHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    g_surf[surfHandle].clipperHandle = clipHandle;
    return DD_OK;
}

WASM_EXPORT int32_t dd_surface_get_clipper(int32_t surfHandle) {
    if (!dd_valid_surf(surfHandle)) {
        return -1;
    }
    return g_surf[surfHandle].clipperHandle;
}

WASM_EXPORT HRESULT dd_surface_set_color_key(int32_t surfHandle, DWORD flags, DWORD lowVal, DWORD highVal) {
    HRESULT hr;
    DD_SURFACE *s;
    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    s = &g_surf[surfHandle];
    hr = dd_check_color_key((int32_t)s->ddHandle, flags, lowVal, highVal);
    if (hr != DD_OK) {
        return hr;
    }
    if (flags & DDCKEY_SRCBLT) {
        s->hasSrcBltCK = TRUE;
        s->ckSrcBlt.dwColorSpaceLowValue = lowVal;
        s->ckSrcBlt.dwColorSpaceHighValue = highVal;
    } else if (flags & DDCKEY_DESTBLT) {
        s->hasDestBltCK = TRUE;
        s->ckDestBlt.dwColorSpaceLowValue = lowVal;
        s->ckDestBlt.dwColorSpaceHighValue = highVal;
    } else if (flags & DDCKEY_SRCOVERLAY) {
        s->hasSrcOverlayCK = TRUE;
        s->ckSrcOverlay.dwColorSpaceLowValue = lowVal;
        s->ckSrcOverlay.dwColorSpaceHighValue = highVal;
    } else if (flags & DDCKEY_DESTOVERLAY) {
        s->hasDestOverlayCK = TRUE;
        s->ckDestOverlay.dwColorSpaceLowValue = lowVal;
        s->ckDestOverlay.dwColorSpaceHighValue = highVal;
    }
    return DD_OK;
}

WASM_EXPORT HRESULT dd_surface_get_color_key_low(int32_t surfHandle, DWORD flags) {
    const DD_SURFACE *s;
    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    s = &g_surf[surfHandle];
    if (flags & DDCKEY_SRCBLT) return s->hasSrcBltCK ? (HRESULT)s->ckSrcBlt.dwColorSpaceLowValue : DDERR_NOCOLORKEY;
    if (flags & DDCKEY_DESTBLT) return s->hasDestBltCK ? (HRESULT)s->ckDestBlt.dwColorSpaceLowValue : DDERR_NOCOLORKEY;
    if (flags & DDCKEY_SRCOVERLAY) return s->hasSrcOverlayCK ? (HRESULT)s->ckSrcOverlay.dwColorSpaceLowValue : DDERR_NOCOLORKEY;
    if (flags & DDCKEY_DESTOVERLAY) return s->hasDestOverlayCK ? (HRESULT)s->ckDestOverlay.dwColorSpaceLowValue : DDERR_NOCOLORKEY;
    return DDERR_INVALIDPARAMS;
}

WASM_EXPORT HRESULT dd_surface_get_color_key_high(int32_t surfHandle, DWORD flags) {
    const DD_SURFACE *s;
    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    s = &g_surf[surfHandle];
    if (flags & DDCKEY_SRCBLT) return s->hasSrcBltCK ? (HRESULT)s->ckSrcBlt.dwColorSpaceHighValue : DDERR_NOCOLORKEY;
    if (flags & DDCKEY_DESTBLT) return s->hasDestBltCK ? (HRESULT)s->ckDestBlt.dwColorSpaceHighValue : DDERR_NOCOLORKEY;
    if (flags & DDCKEY_SRCOVERLAY) return s->hasSrcOverlayCK ? (HRESULT)s->ckSrcOverlay.dwColorSpaceHighValue : DDERR_NOCOLORKEY;
    if (flags & DDCKEY_DESTOVERLAY) return s->hasDestOverlayCK ? (HRESULT)s->ckDestOverlay.dwColorSpaceHighValue : DDERR_NOCOLORKEY;
    return DDERR_INVALIDPARAMS;
}

/* Direct pixel read/write helpers for 8/16/24/32 bpp surfaces */
static DWORD dd_read_pixel_raw(const DD_SURFACE *s, DWORD x, DWORD y) {
    const BYTE *p;
    if (!s->hasPixels || x >= s->dwWidth || y >= s->dwHeight) {
        return 0u;
    }
    switch (s->pf.dwBitCount) {
    case 8u:
        p = &g_pixel_arena[s->pixelOffset + y * s->lPitch + x];
        return (DWORD)p[0];
    case 16u:
        p = &g_pixel_arena[s->pixelOffset + y * s->lPitch + x * 2u];
        return (DWORD)p[0] | ((DWORD)p[1] << 8);
    case 24u:
        p = &g_pixel_arena[s->pixelOffset + y * s->lPitch + x * 3u];
        return (DWORD)p[0] | ((DWORD)p[1] << 8) | ((DWORD)p[2] << 16);
    case 32u:
        p = &g_pixel_arena[s->pixelOffset + y * s->lPitch + x * 4u];
        return (DWORD)p[0] | ((DWORD)p[1] << 8) | ((DWORD)p[2] << 16) | ((DWORD)p[3] << 24);
    default:
        return 0u;
    }
}

static void dd_write_pixel_raw(DD_SURFACE *s, DWORD x, DWORD y, DWORD val) {
    BYTE *p;
    if (!s->hasPixels || x >= s->dwWidth || y >= s->dwHeight) {
        return;
    }
    switch (s->pf.dwBitCount) {
    case 8u:
        p = &g_pixel_arena[s->pixelOffset + y * s->lPitch + x];
        p[0] = (BYTE)(val & 0xFFu);
        break;
    case 16u:
        p = &g_pixel_arena[s->pixelOffset + y * s->lPitch + x * 2u];
        p[0] = (BYTE)(val & 0xFFu);
        p[1] = (BYTE)((val >> 8) & 0xFFu);
        break;
    case 24u:
        p = &g_pixel_arena[s->pixelOffset + y * s->lPitch + x * 3u];
        p[0] = (BYTE)(val & 0xFFu);
        p[1] = (BYTE)((val >> 8) & 0xFFu);
        p[2] = (BYTE)((val >> 16) & 0xFFu);
        break;
    case 32u:
        p = &g_pixel_arena[s->pixelOffset + y * s->lPitch + x * 4u];
        p[0] = (BYTE)(val & 0xFFu);
        p[1] = (BYTE)((val >> 8) & 0xFFu);
        p[2] = (BYTE)((val >> 16) & 0xFFu);
        p[3] = (BYTE)((val >> 24) & 0xFFu);
        break;
    default:
        break;
    }
}

WASM_EXPORT DWORD dd_surface_get_pixel(int32_t surfHandle, DWORD x, DWORD y) {
    if (!dd_valid_surf(surfHandle)) {
        return 0u;
    }
    return dd_read_pixel_raw(&g_surf[surfHandle], x, y);
}

WASM_EXPORT HRESULT dd_surface_set_pixel(int32_t surfHandle, DWORD x, DWORD y, DWORD val) {
    if (!dd_valid_surf(surfHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    if (x >= g_surf[surfHandle].dwWidth || y >= g_surf[surfHandle].dwHeight) {
        return DDERR_INVALIDRECT;
    }
    dd_write_pixel_raw(&g_surf[surfHandle], x, y, val);
    return DD_OK;
}

/* ============================================================================
 * 8. Blt / BltFast & Rect Clipping (ddsblt.c)
 * ============================================================================ */

static BOOL dd_intersect_rect(DD_RECT *out, const DD_RECT *a, const DD_RECT *b) {
    out->left   = (a->left   > b->left)   ? a->left   : b->left;
    out->top    = (a->top    > b->top)    ? a->top    : b->top;
    out->right  = (a->right  < b->right)  ? a->right  : b->right;
    out->bottom = (a->bottom < b->bottom) ? a->bottom : b->bottom;
    return (out->right > out->left && out->bottom > out->top) ? TRUE : FALSE;
}

/* Validate and clip a blt rect against a surface; returns 1 if non-empty */
WASM_EXPORT BOOL dd_validate_rect(LONG left, LONG top, LONG right, LONG bottom, DWORD width, DWORD height) {
    if (left < 0 || top < 0 || right <= left || bottom <= top) {
        return FALSE;
    }
    if (right > (LONG)width || bottom > (LONG)height) {
        return FALSE;
    }
    return TRUE;
}

/* Internal color-fill on one clipped destination rect */
static void dd_fill_rect(DD_SURFACE *dst, const DD_RECT *r, DWORD color, BOOL useDestCK, DD_COLORKEY destCK) {
    LONG x, y;
    for (y = r->top; y < r->bottom; y++) {
        for (x = r->left; x < r->right; x++) {
            if (useDestCK) {
                DWORD cur = dd_read_pixel_raw(dst, (DWORD)x, (DWORD)y);
                if (!dd_color_key_match(cur, destCK.dwColorSpaceLowValue, destCK.dwColorSpaceHighValue)) {
                    continue;
                }
            }
            dd_write_pixel_raw(dst, (DWORD)x, (DWORD)y, color);
        }
    }
}

/* Internal pixel copy (same bpp, supports overlap, src/dest color key) */
static void dd_copy_rect_pixels(
    DD_SURFACE *dst,
    const DD_SURFACE *src,
    const DD_RECT *clipDst,
    LONG dstX0,
    LONG dstY0,
    LONG srcX0,
    LONG srcY0,
    BOOL useSrcCK,
    DD_COLORKEY srcCK,
    BOOL useDestCK,
    DD_COLORKEY destCK
) {
    LONG yStart = clipDst->top;
    LONG yEnd   = clipDst->bottom;
    LONG yStep  = 1;
    LONG xStart = clipDst->left;
    LONG xEnd   = clipDst->right;
    LONG xStep  = 1;
    LONG x, y;

    if (dst == src) {
        if (dstY0 > srcY0) {
            yStart = clipDst->bottom - 1;
            yEnd = clipDst->top - 1;
            yStep = -1;
        }
        if (dstX0 > srcX0) {
            xStart = clipDst->right - 1;
            xEnd = clipDst->left - 1;
            xStep = -1;
        }
    }

    for (y = yStart; y != yEnd; y += yStep) {
        LONG sy = srcY0 + (y - dstY0);
        if (sy < 0 || sy >= (LONG)src->dwHeight) {
            continue;
        }
        for (x = xStart; x != xEnd; x += xStep) {
            LONG sx = srcX0 + (x - dstX0);
            DWORD sp;
            if (sx < 0 || sx >= (LONG)src->dwWidth) {
                continue;
            }
            sp = dd_read_pixel_raw(src, (DWORD)sx, (DWORD)sy);
            if (useSrcCK && dd_color_key_match(sp, srcCK.dwColorSpaceLowValue, srcCK.dwColorSpaceHighValue)) {
                continue;
            }
            if (useDestCK) {
                DWORD dp = dd_read_pixel_raw(dst, (DWORD)x, (DWORD)y);
                if (!dd_color_key_match(dp, destCK.dwColorSpaceLowValue, destCK.dwColorSpaceHighValue)) {
                    continue;
                }
            }
            dd_write_pixel_raw(dst, (DWORD)x, (DWORD)y, sp);
        }
    }
}

WASM_EXPORT HRESULT dd_surface_blt(
    int32_t dstHandle,
    LONG dl, LONG dt, LONG dr, LONG db,
    int32_t srcHandle,
    LONG sl, LONG st, LONG sr, LONG sb,
    DWORD flags,
    DWORD fillColor
) {
    DD_SURFACE *dst;
    DD_SURFACE *src = NULL;
    DD_RECT dstBounds, dstRect, clipRect;
    BOOL useSrcCK = FALSE, useDestCK = FALSE;
    DD_COLORKEY srcCK, destCK;
    DWORD i;
    int32_t clipHandle;

    if (!dd_valid_surf(dstHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    dst = &g_surf[dstHandle];
    if (dst->isLost) {
        return DDERR_SURFACELOST;
    }
    if (dst->isLocked) {
        return DDERR_SURFACEBUSY;
    }

    dstBounds.left = 0;
    dstBounds.top = 0;
    dstBounds.right = (LONG)dst->dwWidth;
    dstBounds.bottom = (LONG)dst->dwHeight;

    if (dl == 0 && dt == 0 && dr == 0 && db == 0) {
        dd_copy_rect(&dstRect, &dstBounds);
    } else {
        if (dr <= dl || db <= dt) {
            return DDERR_INVALIDRECT;
        }
        dstRect.left = dl;
        dstRect.top = dt;
        dstRect.right = dr;
        dstRect.bottom = db;
    }

    if (flags & DDBLT_KEYDEST) {
        if (!dst->hasDestBltCK) {
            return DDERR_COLORKEYNOTSET;
        }
        useDestCK = TRUE;
        destCK = dst->ckDestBlt;
    } else {
        destCK.dwColorSpaceLowValue = 0u;
        destCK.dwColorSpaceHighValue = 0u;
    }

    if (flags & DDBLT_COLORFILL) {
        clipHandle = dst->clipperHandle;
        if (dd_valid_clip(clipHandle) && g_clip[clipHandle].rectCount > 0u) {
            for (i = 0u; i < g_clip[clipHandle].rectCount; i++) {
                DD_RECT tmp;
                if (dd_intersect_rect(&tmp, &dstRect, &g_clip[clipHandle].rects[i]) &&
                    dd_intersect_rect(&clipRect, &tmp, &dstBounds)) {
                    dd_fill_rect(dst, &clipRect, fillColor, useDestCK, destCK);
                }
            }
        } else if (dd_intersect_rect(&clipRect, &dstRect, &dstBounds)) {
            dd_fill_rect(dst, &clipRect, fillColor, useDestCK, destCK);
        }
        return DD_OK;
    }

    if (!dd_valid_surf(srcHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    src = &g_surf[srcHandle];
    if (src->isLost) {
        return DDERR_SURFACELOST;
    }
    if (src->isLocked) {
        return DDERR_SURFACEBUSY;
    }
    if (sl == 0 && st == 0 && sr == 0 && sb == 0) {
        sl = 0; st = 0;
        sr = (LONG)src->dwWidth;
        sb = (LONG)src->dwHeight;
    } else if (!dd_validate_rect(sl, st, sr, sb, src->dwWidth, src->dwHeight)) {
        return DDERR_INVALIDRECT;
    }

    if (dst->pf.dwBitCount != src->pf.dwBitCount) {
        return DDERR_UNSUPPORTEDFORMAT;
    }

    if (flags & DDBLT_KEYSRC) {
        if (!src->hasSrcBltCK) {
            return DDERR_COLORKEYNOTSET;
        }
        useSrcCK = TRUE;
        srcCK = src->ckSrcBlt;
    } else {
        srcCK.dwColorSpaceLowValue = 0u;
        srcCK.dwColorSpaceHighValue = 0u;
    }

    clipHandle = dst->clipperHandle;
    if (dd_valid_clip(clipHandle) && g_clip[clipHandle].rectCount > 0u) {
        for (i = 0u; i < g_clip[clipHandle].rectCount; i++) {
            DD_RECT tmp;
            if (dd_intersect_rect(&tmp, &dstRect, &g_clip[clipHandle].rects[i]) &&
                dd_intersect_rect(&clipRect, &tmp, &dstBounds)) {
                dd_copy_rect_pixels(dst, src, &clipRect, dstRect.left, dstRect.top, sl, st,
                                    useSrcCK, srcCK, useDestCK, destCK);
            }
        }
    } else if (dd_intersect_rect(&clipRect, &dstRect, &dstBounds)) {
        dd_copy_rect_pixels(dst, src, &clipRect, dstRect.left, dstRect.top, sl, st,
                            useSrcCK, srcCK, useDestCK, destCK);
    }

    return DD_OK;
}

WASM_EXPORT HRESULT dd_surface_blt_fast(
    int32_t dstHandle,
    DWORD dstX,
    DWORD dstY,
    int32_t srcHandle,
    LONG sl, LONG st, LONG sr, LONG sb,
    DWORD trans
) {
    DD_SURFACE *dst;
    DD_SURFACE *src;
    DD_RECT dstRect;
    LONG w, h;
    DWORD bltFlags = 0u;

    if (!dd_valid_surf(dstHandle) || !dd_valid_surf(srcHandle)) {
        return DDERR_INVALIDOBJECT;
    }
    dst = &g_surf[dstHandle];
    src = &g_surf[srcHandle];
    if (dst->clipperHandle >= 0) {
        return DDERR_BLTFASTCANTCLIP;
    }
    if (sl == 0 && st == 0 && sr == 0 && sb == 0) {
        sl = 0; st = 0;
        sr = (LONG)src->dwWidth;
        sb = (LONG)src->dwHeight;
    } else if (!dd_validate_rect(sl, st, sr, sb, src->dwWidth, src->dwHeight)) {
        return DDERR_INVALIDRECT;
    }
    w = sr - sl;
    h = sb - st;
    if ((LONG)dstX + w > (LONG)dst->dwWidth || (LONG)dstY + h > (LONG)dst->dwHeight) {
        return DDERR_INVALIDRECT;
    }
    dstRect.left = (LONG)dstX;
    dstRect.top = (LONG)dstY;
    dstRect.right = (LONG)dstX + w;
    dstRect.bottom = (LONG)dstY + h;

    if (trans & DDBLTFAST_SRCCOLORKEY) {
        bltFlags |= DDBLT_KEYSRC;
    }
    if (trans & DDBLTFAST_DESTCOLORKEY) {
        bltFlags |= DDBLT_KEYDEST;
    }
    return dd_surface_blt(
        dstHandle,
        dstRect.left, dstRect.top, dstRect.right, dstRect.bottom,
        srcHandle,
        sl, st, sr, sb,
        bltFlags,
        0u
    );
}

/* Exposed helper: clip rect against a clipper's list, returns clipped count */
WASM_EXPORT DWORD dd_clip_rect_count(int32_t clipHandle, LONG left, LONG top, LONG right, LONG bottom) {
    DD_RECT target, out;
    DWORD i, count = 0u;
    if (!dd_valid_clip(clipHandle) || right <= left || bottom <= top) {
        return 0u;
    }
    target.left = left;
    target.top = top;
    target.right = right;
    target.bottom = bottom;
    for (i = 0u; i < g_clip[clipHandle].rectCount; i++) {
        if (dd_intersect_rect(&out, &target, &g_clip[clipHandle].rects[i])) {
            count++;
        }
    }
    return count;
}

/* Exposed helper: query current pixel arena usage in bytes */
WASM_EXPORT DWORD dd_get_arena_used(void) {
    return g_arena_bump;
}

WASM_EXPORT DWORD dd_get_arena_capacity(void) {
    return PIXEL_ARENA_BYTES;
}
