/*
 * NT 5.1 (Windows XP SP1) WOW16 GDI16 (base/mvdm/wow16/gdi)
 * 16-bit WMF metafile, Aldus Placeable Metafile header, record walker,
 * BITMAP16/POINT16/RECT16/LOGFONT16 <-> 32-bit thunk helpers, and
 * 16-bit GDI handle slot table.
 *
 * Freestanding C compiled to wasm32-unknown-unknown with zero imports.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/gdi/gdi16.h:
 *       METAHEADER16 (18 bytes: mtType, mtHeaderSize, mtVersion, mtSize,
 *       mtSize2, mtNoObjects, mtMaxRecord, mtNoParameters),
 *       LOGFONT16 (50 bytes: 5x int16, 8x BYTE, lfFaceName[LF_FACESIZE=32]),
 *       LOGFONT32FROM16 macro,
 *       MEMORYMETAFILE (1), DISKMETAFILE (2),
 *       METAVERSION (0x0300), METAVERSION100 (0x0100),
 *       HEADERSIZE (9 words), RECHDRSIZE (6 bytes),
 *       OBJ_PEN (1) .. OBJ_MEMDC (10), MIN_OBJ/MAX_OBJ,
 *       ID_METADC (0x444D), METADCBIT (0x1).
 *   - base/mvdm/wow16/gdi/metacons.inc:
 *       META_* record function constants (0x001E..0x0F43, 0x0548, 0x01F0..0x06FF).
 *   - base/mvdm/wow16/gdi/meta.c:
 *       IsValidMetaFile header checks, AddToHandleTable linear first-free scan,
 *       alpfnMetaFunc dispatch range MAX_META_DISPATCH (0x48).
 *   - base/mvdm/wow16/gdi/metarec.c:
 *       Record creation/header initialization (mtHeaderSize=HEADERSIZE,
 *       mtVersion=METAVERSION, mtType=MEMORYMETAFILE/DISKMETAFILE).
 *   - base/mvdm/wow16/gdi/gdi.def:
 *       WOW16 GDI export ordinals and metadata.
 *   - base/mvdm/wow16/gdi/fontres.c:
 *       IAddFontResource/IRemoveFontResource/ICreateDIBPatternBrush wrappers.
 *
 * All exported 8-bit parameters use uint8_t (never signed char) to avoid
 * wasm32 signext i8 ABI mismatches. No libc, no memcpy/memset/64-bit mul.
 * All scratch buffers are static to stay well under the 64 KiB wasm32 stack.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Status / result codes ---- */

#define WOW16GDI_OK                     0U
#define WOW16GDI_ERR_NULL               1U
#define WOW16GDI_ERR_RANGE              2U
#define WOW16GDI_ERR_TYPE               3U
#define WOW16GDI_ERR_HEADER_SIZE        4U
#define WOW16GDI_ERR_VERSION            5U
#define WOW16GDI_ERR_KEY                6U
#define WOW16GDI_ERR_CHECKSUM           7U
#define WOW16GDI_ERR_REC_SIZE           8U
#define WOW16GDI_ERR_NO_EOF             9U
#define WOW16GDI_ERR_FULL               10U
#define WOW16GDI_ERR_NOT_FOUND          11U
#define WOW16GDI_ERR_INVALID_HANDLE     12U
#define WOW16GDI_ERR_META_SIZE          13U
#define WOW16GDI_ERR_OBJ_TYPE           14U

/* ---- Constants from base/mvdm/wow16/gdi/gdi16.h ---- */

#define WMF_HEADER_BYTES                18U
#define WMF_HEADER_WORDS                9U     /* HEADERSIZE */
#define WMF_TYPE_MEMORY                 1U     /* MEMORYMETAFILE */
#define WMF_TYPE_DISK                   2U     /* DISKMETAFILE */
#define WMF_VERSION_100                 0x0100U /* METAVERSION100 */
#define WMF_VERSION_300                 0x0300U /* METAVERSION */

#define WMF_PLACEABLE_KEY               0x9AC6CDD7U
#define WMF_PLACEABLE_BYTES             22U

#define WMF_RECORD_HEADER_BYTES         6U     /* RECHDRSIZE */
#define WMF_RECORD_MIN_WORDS            3U     /* 6 bytes / 2 */
#define WMF_FUNC_EOF                    0x0000U

#define WMF_ID_METADC                   0x444DU /* ID_METADC "MD" */
#define WMF_METADCBIT                   0x0001U /* METADCBIT */

#define WOW16_LF_FACESIZE               32U
#define WOW16_BITMAP16_BYTES            14U
#define WOW32_BITMAP32_BYTES            24U
#define WOW16_POINT16_BYTES             4U
#define WOW32_POINT32_BYTES             8U
#define WOW16_RECT16_BYTES              8U
#define WOW32_RECT32_BYTES              16U
#define WOW16_LOGFONT16_BYTES           50U
#define WOW32_LOGFONT32_BYTES           60U

/* GDI object types from base/mvdm/wow16/gdi/gdi16.h */
#define GDI16_OBJ_PEN                   1U
#define GDI16_OBJ_BRUSH                 2U
#define GDI16_OBJ_DC                    3U
#define GDI16_OBJ_METADC                4U
#define GDI16_OBJ_PALETTE               5U
#define GDI16_OBJ_FONT                  6U
#define GDI16_OBJ_BITMAP                7U
#define GDI16_OBJ_RGN                   8U
#define GDI16_OBJ_METAFILE              9U
#define GDI16_OBJ_MEMDC                 10U

/* WMF record categories returned by wow16gdi_classify_wmf_func */
#define WMF_CAT_UNKNOWN                 0U
#define WMF_CAT_EOF                     1U
#define WMF_CAT_STATE                   2U
#define WMF_CAT_DRAW                    3U
#define WMF_CAT_CLIP_REGION             4U
#define WMF_CAT_OBJECT_CREATE           5U
#define WMF_CAT_OBJECT_SELECT_DELETE    6U
#define WMF_CAT_TEXT                    7U
#define WMF_CAT_BITMAP_DIB              8U
#define WMF_CAT_PALETTE                 9U
#define WMF_CAT_ESCAPE_COMMENT          10U

/* WMF function opcodes from base/mvdm/wow16/gdi/metacons.inc & gdi16.h */
#define META_SETBKCOLOR                 0x0201U
#define META_SETBKMODE                  0x0102U
#define META_SETMAPMODE                 0x0103U
#define META_SETROP2                    0x0104U
#define META_SETRELABS                  0x0105U
#define META_SETPOLYFILLMODE            0x0106U
#define META_SETSTRETCHBLTMODE          0x0107U
#define META_SETTEXTCHAREXTRA           0x0108U
#define META_SETTEXTCOLOR               0x0209U
#define META_SETTEXTJUSTIFICATION       0x020AU
#define META_SETWINDOWORG               0x020BU
#define META_SETWINDOWEXT               0x020CU
#define META_SETVIEWPORTORG             0x020DU
#define META_SETVIEWPORTEXT             0x020EU
#define META_OFFSETWINDOWORG            0x020FU
#define META_SCALEWINDOWEXT             0x0400U
#define META_OFFSETVIEWPORTORG          0x0211U
#define META_SCALEVIEWPORTEXT           0x0412U
#define META_LINETO                     0x0213U
#define META_MOVETO                     0x0214U
#define META_EXCLUDECLIPRECT            0x0415U
#define META_INTERSECTCLIPRECT          0x0416U
#define META_ARC                        0x0817U
#define META_ELLIPSE                    0x0418U
#define META_FLOODFILL                  0x0419U
#define META_PIE                        0x081AU
#define META_RECTANGLE                  0x041BU
#define META_ROUNDRECT                  0x061CU
#define META_PATBLT                     0x061DU
#define META_SAVEDC                     0x001EU
#define META_SETPIXEL                   0x041FU
#define META_OFFSETCLIPRGN              0x0220U
#define META_TEXTOUT                    0x0521U
#define META_BITBLT                     0x0922U
#define META_STRETCHBLT                 0x0B23U
#define META_POLYGON                    0x0324U
#define META_POLYLINE                   0x0325U
#define META_ESCAPE                     0x0626U
#define META_RESTOREDC                  0x0127U
#define META_FILLREGION                 0x0228U
#define META_FRAMEREGION                0x0529U
#define META_INVERTREGION               0x012AU
#define META_PAINTREGION                0x012BU
#define META_SELECTCLIPREGION           0x012CU
#define META_SELECTOBJECT               0x012DU
#define META_SETTEXTALIGN               0x012EU
#define META_DRAWTEXT                   0x062FU
#define META_CHORD                      0x0830U
#define META_SETMAPPERFLAGS             0x0231U
#define META_EXTTEXTOUT                 0x0A32U
#define META_SETDIBTODEV                0x0D33U
#define META_SELECTPALETTE              0x0234U
#define META_REALIZEPALETTE             0x0035U
#define META_ANIMATEPALETTE             0x0436U
#define META_SETPALENTRIES              0x0037U
#define META_POLYPOLYGON                0x0538U
#define META_RESIZEPALETTE              0x0139U
#define META_DIBBITBLT                  0x0940U
#define META_DIBSTRETCHBLT              0x0B41U
#define META_DIBCREATEPATTERNBRUSH      0x0142U
#define META_STRETCHDIB                 0x0F43U
#define META_EXTFLOODFILL               0x0548U
#define META_RESETDC                    0x0149U
#define META_STARTDOC                   0x0150U
#define META_STARTPAGE                  0x0051U
#define META_ENDPAGE                    0x0052U
#define META_ENDDOC                     0x0053U
#define META_ABORTDOC                   0x0054U
#define META_DELETEOBJECT               0x01F0U
#define META_CREATEPALETTE              0x00F7U
#define META_CREATEBRUSH                0x00F8U
#define META_CREATEPATTERNBRUSH         0x01F9U
#define META_CREATEPENINDIRECT          0x02FAU
#define META_CREATEFONTINDIRECT         0x02FBU
#define META_CREATEBRUSHINDIRECT        0x02FCU
#define META_CREATEBITMAPINDIRECT       0x02FDU
#define META_CREATEBITMAP               0x06FEU
#define META_CREATEREGION               0x06FFU

/* Handle slot table capacity */
#define GDI16_MAX_HANDLES               64U
#define GDI16_HANDLE_BASE               0x0100U
#define GDI16_HANDLE_STRIDE             4U

/* Static scratch buffers for wasm32 linear memory interop */
#define WOW16GDI_BUF_SIZE               4096U
#define WOW16GDI_AUX_SIZE               256U

static uint8_t g_buf[WOW16GDI_BUF_SIZE];
static uint8_t g_aux[WOW16GDI_AUX_SIZE];

/* 16-bit <-> 32-bit GDI handle slot table */
static uint32_t g_handle32[GDI16_MAX_HANDLES];
static uint32_t g_handle_type[GDI16_MAX_HANDLES];
static uint8_t  g_handle_used[GDI16_MAX_HANDLES];

/* ---- Freestanding little-endian helpers (no libc, no memcpy/memset) ---- */

static uint16_t read_u16_le(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static int16_t read_i16_le(const uint8_t *p) {
    return (int16_t)read_u16_le(p);
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static int32_t read_i32_le(const uint8_t *p) {
    return (int32_t)read_u32_le(p);
}

static void write_u16_le(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static void write_i16_le(uint8_t *p, int16_t v) {
    write_u16_le(p, (uint16_t)v);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static void write_i32_le(uint8_t *p, int32_t v) {
    write_u32_le(p, (uint32_t)v);
}

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = 0U;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

/* ---- Buffer accessors for host/JS interop ---- */

WASM_EXPORT uint8_t *wow16gdi_buf_ptr(void) {
    return g_buf;
}

WASM_EXPORT uint32_t wow16gdi_buf_size(void) {
    return WOW16GDI_BUF_SIZE;
}

WASM_EXPORT uint8_t *wow16gdi_aux_ptr(void) {
    return g_aux;
}

WASM_EXPORT uint32_t wow16gdi_aux_size(void) {
    return WOW16GDI_AUX_SIZE;
}

/* ---- WMF 18-byte header (METAHEADER16 in gdi16.h) ---- */

WASM_EXPORT uint32_t wow16gdi_wmf_header_verify(const uint8_t *hdr, uint32_t len) {
    uint16_t mt_type;
    uint16_t mt_header_size;
    uint16_t mt_version;
    uint32_t mt_size;

    if (!hdr) {
        return WOW16GDI_ERR_NULL;
    }
    if (len < WMF_HEADER_BYTES) {
        return WOW16GDI_ERR_RANGE;
    }

    mt_type = read_u16_le(hdr + 0);
    mt_header_size = read_u16_le(hdr + 2);
    mt_version = read_u16_le(hdr + 4);
    mt_size = read_u32_le(hdr + 6);

    /* Mirrors IsValidMetaFile() in base/mvdm/wow16/gdi/meta.c */
    if (mt_type != WMF_TYPE_MEMORY && mt_type != WMF_TYPE_DISK) {
        return WOW16GDI_ERR_TYPE;
    }
    if (mt_header_size != WMF_HEADER_WORDS) {
        return WOW16GDI_ERR_HEADER_SIZE;
    }
    if (mt_version != WMF_VERSION_100 && mt_version != WMF_VERSION_300) {
        return WOW16GDI_ERR_VERSION;
    }
    if (mt_size < WMF_HEADER_WORDS) {
        return WOW16GDI_ERR_META_SIZE;
    }

    return WOW16GDI_OK;
}

WASM_EXPORT uint32_t wow16gdi_wmf_header_encode(
    uint8_t *out,
    uint32_t out_len,
    uint32_t mt_type,
    uint32_t mt_version,
    uint32_t mt_size_words,
    uint32_t mt_no_objects,
    uint32_t mt_max_record_words,
    uint32_t mt_no_parameters
) {
    if (!out) {
        return WOW16GDI_ERR_NULL;
    }
    if (out_len < WMF_HEADER_BYTES) {
        return WOW16GDI_ERR_RANGE;
    }
    if (mt_type != WMF_TYPE_MEMORY && mt_type != WMF_TYPE_DISK) {
        return WOW16GDI_ERR_TYPE;
    }
    if (mt_version != WMF_VERSION_100 && mt_version != WMF_VERSION_300) {
        return WOW16GDI_ERR_VERSION;
    }
    if (mt_size_words < WMF_HEADER_WORDS) {
        return WOW16GDI_ERR_META_SIZE;
    }

    write_u16_le(out + 0, (uint16_t)mt_type);
    write_u16_le(out + 2, (uint16_t)WMF_HEADER_WORDS);
    write_u16_le(out + 4, (uint16_t)mt_version);
    write_u32_le(out + 6, mt_size_words);
    write_u16_le(out + 10, (uint16_t)(mt_no_objects & 0xFFFFU));
    write_u32_le(out + 12, mt_max_record_words);
    write_u16_le(out + 16, (uint16_t)(mt_no_parameters & 0xFFFFU));
    return WOW16GDI_OK;
}

/*
 * Decode 18-byte METAHEADER16 into 7 little-endian uint32_t fields (28 bytes):
 *   [0] mtType, [1] mtHeaderSize, [2] mtVersion, [3] mtSize (words),
 *   [4] mtNoObjects, [5] mtMaxRecord (words), [6] mtNoParameters.
 */
WASM_EXPORT uint32_t wow16gdi_wmf_header_decode(
    const uint8_t *hdr,
    uint32_t len,
    uint32_t *out7
) {
    uint32_t rc;
    if (!out7) {
        return WOW16GDI_ERR_NULL;
    }
    rc = wow16gdi_wmf_header_verify(hdr, len);
    if (rc != WOW16GDI_OK) {
        return rc;
    }
    out7[0] = (uint32_t)read_u16_le(hdr + 0);
    out7[1] = (uint32_t)read_u16_le(hdr + 2);
    out7[2] = (uint32_t)read_u16_le(hdr + 4);
    out7[3] = read_u32_le(hdr + 6);
    out7[4] = (uint32_t)read_u16_le(hdr + 10);
    out7[5] = read_u32_le(hdr + 12);
    out7[6] = (uint32_t)read_u16_le(hdr + 16);
    return WOW16GDI_OK;
}

/* ---- 22-byte Aldus Placeable Metafile header ---- */

WASM_EXPORT uint32_t wow16gdi_placeable_checksum(const uint8_t *hdr, uint32_t len) {
    uint32_t i;
    uint16_t sum = 0U;

    if (!hdr || len < WMF_PLACEABLE_BYTES) {
        return 0U;
    }
    /* XOR of the first 10 16-bit little-endian words (bytes 0..19) */
    for (i = 0; i < 10U; i++) {
        sum ^= read_u16_le(hdr + (i * 2U));
    }
    return (uint32_t)sum;
}

WASM_EXPORT uint32_t wow16gdi_placeable_verify(const uint8_t *hdr, uint32_t len) {
    uint32_t key;
    uint16_t stored;
    uint16_t calc;

    if (!hdr) {
        return WOW16GDI_ERR_NULL;
    }
    if (len < WMF_PLACEABLE_BYTES) {
        return WOW16GDI_ERR_RANGE;
    }
    key = read_u32_le(hdr + 0);
    if (key != WMF_PLACEABLE_KEY) {
        return WOW16GDI_ERR_KEY;
    }
    stored = read_u16_le(hdr + 20);
    calc = (uint16_t)wow16gdi_placeable_checksum(hdr, len);
    if (stored != calc) {
        return WOW16GDI_ERR_CHECKSUM;
    }
    return WOW16GDI_OK;
}

WASM_EXPORT uint32_t wow16gdi_placeable_encode(
    uint8_t *out,
    uint32_t out_len,
    uint32_t hmf,
    uint32_t left_i16,
    uint32_t top_i16,
    uint32_t right_i16,
    uint32_t bottom_i16,
    uint32_t inch
) {
    uint16_t sum;

    if (!out) {
        return WOW16GDI_ERR_NULL;
    }
    if (out_len < WMF_PLACEABLE_BYTES) {
        return WOW16GDI_ERR_RANGE;
    }
    write_u32_le(out + 0, WMF_PLACEABLE_KEY);
    write_u16_le(out + 4, (uint16_t)(hmf & 0xFFFFU));
    write_u16_le(out + 6, (uint16_t)(left_i16 & 0xFFFFU));
    write_u16_le(out + 8, (uint16_t)(top_i16 & 0xFFFFU));
    write_u16_le(out + 10, (uint16_t)(right_i16 & 0xFFFFU));
    write_u16_le(out + 12, (uint16_t)(bottom_i16 & 0xFFFFU));
    write_u16_le(out + 14, (uint16_t)(inch & 0xFFFFU));
    write_u32_le(out + 16, 0U);
    sum = (uint16_t)wow16gdi_placeable_checksum(out, WMF_PLACEABLE_BYTES);
    write_u16_le(out + 20, sum);
    return WOW16GDI_OK;
}

/*
 * Decode 22-byte Aldus Placeable Metafile header into 9 uint32_t fields (36 bytes):
 *   [0] key, [1] hmf, [2] left (sign-ext int32), [3] top, [4] right, [5] bottom,
 *   [6] inch, [7] reserved, [8] checksum.
 */
WASM_EXPORT uint32_t wow16gdi_placeable_decode(
    const uint8_t *hdr,
    uint32_t len,
    uint32_t *out9
) {
    uint32_t rc;
    if (!out9) {
        return WOW16GDI_ERR_NULL;
    }
    rc = wow16gdi_placeable_verify(hdr, len);
    if (rc != WOW16GDI_OK) {
        return rc;
    }
    out9[0] = read_u32_le(hdr + 0);
    out9[1] = (uint32_t)read_u16_le(hdr + 4);
    out9[2] = (uint32_t)(int32_t)read_i16_le(hdr + 6);
    out9[3] = (uint32_t)(int32_t)read_i16_le(hdr + 8);
    out9[4] = (uint32_t)(int32_t)read_i16_le(hdr + 10);
    out9[5] = (uint32_t)(int32_t)read_i16_le(hdr + 12);
    out9[6] = (uint32_t)read_u16_le(hdr + 14);
    out9[7] = read_u32_le(hdr + 16);
    out9[8] = (uint32_t)read_u16_le(hdr + 20);
    return WOW16GDI_OK;
}

/* ---- WMF record opcode classifier & walker ---- */

WASM_EXPORT uint32_t wow16gdi_classify_wmf_func(uint32_t rd_function) {
    uint16_t fn = (uint16_t)(rd_function & 0xFFFFU);
    switch (fn) {
    case WMF_FUNC_EOF:
        return WMF_CAT_EOF;

    case META_SETBKCOLOR:
    case META_SETBKMODE:
    case META_SETMAPMODE:
    case META_SETROP2:
    case META_SETRELABS:
    case META_SETPOLYFILLMODE:
    case META_SETSTRETCHBLTMODE:
    case META_SETTEXTCHAREXTRA:
    case META_SETTEXTCOLOR:
    case META_SETTEXTJUSTIFICATION:
    case META_SETWINDOWORG:
    case META_SETWINDOWEXT:
    case META_SETVIEWPORTORG:
    case META_SETVIEWPORTEXT:
    case META_OFFSETWINDOWORG:
    case META_SCALEWINDOWEXT:
    case META_OFFSETVIEWPORTORG:
    case META_SCALEVIEWPORTEXT:
    case META_SAVEDC:
    case META_RESTOREDC:
    case META_SETTEXTALIGN:
    case META_SETMAPPERFLAGS:
    case META_RESETDC:
    case META_STARTDOC:
    case META_STARTPAGE:
    case META_ENDPAGE:
    case META_ENDDOC:
    case META_ABORTDOC:
        return WMF_CAT_STATE;

    case META_LINETO:
    case META_MOVETO:
    case META_ARC:
    case META_ELLIPSE:
    case META_FLOODFILL:
    case META_EXTFLOODFILL:
    case META_PIE:
    case META_RECTANGLE:
    case META_ROUNDRECT:
    case META_PATBLT:
    case META_SETPIXEL:
    case META_POLYGON:
    case META_POLYLINE:
    case META_POLYPOLYGON:
    case META_CHORD:
        return WMF_CAT_DRAW;

    case META_EXCLUDECLIPRECT:
    case META_INTERSECTCLIPRECT:
    case META_OFFSETCLIPRGN:
    case META_FILLREGION:
    case META_FRAMEREGION:
    case META_INVERTREGION:
    case META_PAINTREGION:
    case META_SELECTCLIPREGION:
        return WMF_CAT_CLIP_REGION;

    case META_TEXTOUT:
    case META_EXTTEXTOUT:
    case META_DRAWTEXT:
        return WMF_CAT_TEXT;

    case META_BITBLT:
    case META_STRETCHBLT:
    case META_SETDIBTODEV:
    case META_DIBBITBLT:
    case META_DIBSTRETCHBLT:
    case META_STRETCHDIB:
        return WMF_CAT_BITMAP_DIB;

    case META_SELECTPALETTE:
    case META_REALIZEPALETTE:
    case META_ANIMATEPALETTE:
    case META_SETPALENTRIES:
    case META_RESIZEPALETTE:
        return WMF_CAT_PALETTE;

    case META_ESCAPE:
        return WMF_CAT_ESCAPE_COMMENT;

    case META_SELECTOBJECT:
    case META_DELETEOBJECT:
        return WMF_CAT_OBJECT_SELECT_DELETE;

    case META_CREATEPALETTE:
    case META_CREATEBRUSH:
    case META_CREATEPATTERNBRUSH:
    case META_CREATEPENINDIRECT:
    case META_CREATEFONTINDIRECT:
    case META_CREATEBRUSHINDIRECT:
    case META_CREATEBITMAPINDIRECT:
    case META_CREATEBITMAP:
    case META_CREATEREGION:
    case META_DIBCREATEPATTERNBRUSH:
        return WMF_CAT_OBJECT_CREATE;

    default:
        return WMF_CAT_UNKNOWN;
    }
}

/*
 * Walk WMF records starting at offset `start_offset` (0 if starting right at
 * the first record, 18 if starting at METAHEADER16, 40 if Aldus + WMF header).
 *
 * Writes 6 uint32_t summary fields (24 bytes) to `out6` if non-null:
 *   [0] record_count (including EOF record)
 *   [1] max_record_words
 *   [2] end_offset (byte offset immediately after EOF record)
 *   [3] object_create_count
 *   [4] draw_count
 *   [5] eof_found (1 if EOF 0x0000 seen, 0 otherwise)
 */
WASM_EXPORT uint32_t wow16gdi_walk_wmf_records(
    const uint8_t *data,
    uint32_t len,
    uint32_t start_offset,
    uint32_t *out6
) {
    uint32_t pos = start_offset;
    uint32_t count = 0U;
    uint32_t max_words = 0U;
    uint32_t creates = 0U;
    uint32_t draws = 0U;
    uint32_t eof_found = 0U;

    if (!data) {
        return WOW16GDI_ERR_NULL;
    }
    if (start_offset > len) {
        return WOW16GDI_ERR_RANGE;
    }

    while (pos < len) {
        uint32_t rd_size;
        uint32_t rd_bytes;
        uint16_t rd_func;
        uint32_t cat;

        if (len - pos < WMF_RECORD_HEADER_BYTES) {
            return WOW16GDI_ERR_RANGE;
        }
        rd_size = read_u32_le(data + pos);
        rd_func = read_u16_le(data + pos + 4U);

        if (rd_size < WMF_RECORD_MIN_WORDS) {
            return WOW16GDI_ERR_REC_SIZE;
        }
        /* Guard against overflow when converting 16-bit words to bytes */
        if (rd_size > 0x7FFFFFFFU) {
            return WOW16GDI_ERR_RANGE;
        }
        rd_bytes = rd_size << 1;
        if (rd_bytes > len - pos) {
            return WOW16GDI_ERR_RANGE;
        }

        count++;
        if (rd_size > max_words) {
            max_words = rd_size;
        }
        cat = wow16gdi_classify_wmf_func((uint32_t)rd_func);
        if (cat == WMF_CAT_OBJECT_CREATE) {
            creates++;
        } else if (cat == WMF_CAT_DRAW) {
            draws++;
        }

        pos += rd_bytes;
        if (rd_func == WMF_FUNC_EOF) {
            eof_found = 1U;
            break;
        }
    }

    if (out6) {
        out6[0] = count;
        out6[1] = max_words;
        out6[2] = pos;
        out6[3] = creates;
        out6[4] = draws;
        out6[5] = eof_found;
    }

    return eof_found ? WOW16GDI_OK : WOW16GDI_ERR_NO_EOF;
}

/* ---- 16-bit <-> 32-bit struct thunk helpers ---- */

/* POINT16 (4B: int16 x, y) -> POINT32 (8B: int32 x, y) */
WASM_EXPORT uint32_t wow16gdi_point16_to_32(const uint8_t *src16, uint8_t *dst32) {
    if (!src16 || !dst32) {
        return WOW16GDI_ERR_NULL;
    }
    write_i32_le(dst32 + 0, (int32_t)read_i16_le(src16 + 0));
    write_i32_le(dst32 + 4, (int32_t)read_i16_le(src16 + 2));
    return WOW16GDI_OK;
}

/* POINT32 (8B: int32 x, y) -> POINT16 (4B: int16 x, y) */
WASM_EXPORT uint32_t wow16gdi_point32_to_16(const uint8_t *src32, uint8_t *dst16) {
    if (!src32 || !dst16) {
        return WOW16GDI_ERR_NULL;
    }
    write_i16_le(dst16 + 0, (int16_t)read_i32_le(src32 + 0));
    write_i16_le(dst16 + 2, (int16_t)read_i32_le(src32 + 4));
    return WOW16GDI_OK;
}

/* RECT16 (8B: int16 l, t, r, b) -> RECT32 (16B: int32 l, t, r, b) */
WASM_EXPORT uint32_t wow16gdi_rect16_to_32(const uint8_t *src16, uint8_t *dst32) {
    if (!src16 || !dst32) {
        return WOW16GDI_ERR_NULL;
    }
    write_i32_le(dst32 + 0,  (int32_t)read_i16_le(src16 + 0));
    write_i32_le(dst32 + 4,  (int32_t)read_i16_le(src16 + 2));
    write_i32_le(dst32 + 8,  (int32_t)read_i16_le(src16 + 4));
    write_i32_le(dst32 + 12, (int32_t)read_i16_le(src16 + 6));
    return WOW16GDI_OK;
}

/* RECT32 (16B: int32 l, t, r, b) -> RECT16 (8B: int16 l, t, r, b) */
WASM_EXPORT uint32_t wow16gdi_rect32_to_16(const uint8_t *src32, uint8_t *dst16) {
    if (!src32 || !dst16) {
        return WOW16GDI_ERR_NULL;
    }
    write_i16_le(dst16 + 0, (int16_t)read_i32_le(src32 + 0));
    write_i16_le(dst16 + 2, (int16_t)read_i32_le(src32 + 4));
    write_i16_le(dst16 + 4, (int16_t)read_i32_le(src32 + 8));
    write_i16_le(dst16 + 6, (int16_t)read_i32_le(src32 + 12));
    return WOW16GDI_OK;
}

/*
 * BITMAP16 (14B) <-> BITMAP32 (24B):
 *   BITMAP16: bmType(i16@0), bmWidth(i16@2), bmHeight(i16@4), bmWidthBytes(i16@6),
 *             bmPlanes(u8@8), bmBitsPixel(u8@9), bmBits(u32@10)
 *   BITMAP32: bmType(i32@0), bmWidth(i32@4), bmHeight(i32@8), bmWidthBytes(i32@12),
 *             bmPlanes(u16@16), bmBitsPixel(u16@18), bmBits(u32@20)
 */
WASM_EXPORT uint32_t wow16gdi_bitmap16_to_32(const uint8_t *src16, uint8_t *dst32) {
    if (!src16 || !dst32) {
        return WOW16GDI_ERR_NULL;
    }
    write_i32_le(dst32 + 0,  (int32_t)read_i16_le(src16 + 0));
    write_i32_le(dst32 + 4,  (int32_t)read_i16_le(src16 + 2));
    write_i32_le(dst32 + 8,  (int32_t)read_i16_le(src16 + 4));
    write_i32_le(dst32 + 12, (int32_t)read_i16_le(src16 + 6));
    write_u16_le(dst32 + 16, (uint16_t)src16[8]);
    write_u16_le(dst32 + 18, (uint16_t)src16[9]);
    write_u32_le(dst32 + 20, read_u32_le(src16 + 10));
    return WOW16GDI_OK;
}

WASM_EXPORT uint32_t wow16gdi_bitmap32_to_16(const uint8_t *src32, uint8_t *dst16) {
    if (!src32 || !dst16) {
        return WOW16GDI_ERR_NULL;
    }
    write_i16_le(dst16 + 0,  (int16_t)read_i32_le(src32 + 0));
    write_i16_le(dst16 + 2,  (int16_t)read_i32_le(src32 + 4));
    write_i16_le(dst16 + 4,  (int16_t)read_i32_le(src32 + 8));
    write_i16_le(dst16 + 6,  (int16_t)read_i32_le(src32 + 12));
    dst16[8] = (uint8_t)(read_u16_le(src32 + 16) & 0xFFU);
    dst16[9] = (uint8_t)(read_u16_le(src32 + 18) & 0xFFU);
    write_u32_le(dst16 + 10, read_u32_le(src32 + 20));
    return WOW16GDI_OK;
}

/*
 * LOGFONT16 (50B) <-> LOGFONT32 (60B) matching LOGFONT32FROM16 in gdi16.h:
 *   LOGFONT16: lfHeight(i16@0), lfWidth(i16@2), lfEscapement(i16@4),
 *              lfOrientation(i16@6), lfWeight(i16@8),
 *              8x BYTE attrs @10..17 (Italic, Underline, StrikeOut, CharSet,
 *              OutPrecision, ClipPrecision, Quality, PitchAndFamily),
 *              lfFaceName[32] @18..49
 *   LOGFONT32: lfHeight(i32@0), lfWidth(i32@4), lfEscapement(i32@8),
 *              lfOrientation(i32@12), lfWeight(i32@16),
 *              8x BYTE attrs @20..27,
 *              lfFaceName[32] @28..59
 */
WASM_EXPORT uint32_t wow16gdi_logfont16_to_32(const uint8_t *src16, uint8_t *dst32) {
    if (!src16 || !dst32) {
        return WOW16GDI_ERR_NULL;
    }
    write_i32_le(dst32 + 0,  (int32_t)read_i16_le(src16 + 0));
    write_i32_le(dst32 + 4,  (int32_t)read_i16_le(src16 + 2));
    write_i32_le(dst32 + 8,  (int32_t)read_i16_le(src16 + 4));
    write_i32_le(dst32 + 12, (int32_t)read_i16_le(src16 + 6));
    write_i32_le(dst32 + 16, (int32_t)read_i16_le(src16 + 8));
    /* Copy the 8 byte attributes + 32-byte lfFaceName */
    copy_bytes(dst32 + 20, src16 + 10, 8U + WOW16_LF_FACESIZE);
    return WOW16GDI_OK;
}

WASM_EXPORT uint32_t wow16gdi_logfont32_to_16(const uint8_t *src32, uint8_t *dst16) {
    if (!src32 || !dst16) {
        return WOW16GDI_ERR_NULL;
    }
    write_i16_le(dst16 + 0, (int16_t)read_i32_le(src32 + 0));
    write_i16_le(dst16 + 2, (int16_t)read_i32_le(src32 + 4));
    write_i16_le(dst16 + 4, (int16_t)read_i32_le(src32 + 8));
    write_i16_le(dst16 + 6, (int16_t)read_i32_le(src32 + 12));
    write_i16_le(dst16 + 8, (int16_t)read_i32_le(src32 + 16));
    /* Copy the 8 byte attributes + 32-byte lfFaceName */
    copy_bytes(dst16 + 10, src32 + 20, 8U + WOW16_LF_FACESIZE);
    return WOW16GDI_OK;
}

/* ---- 16-bit GDI handle slot table (HGDI16 <-> HGDI32, 64 slots) ---- */

static uint32_t slot_to_hgdi16(uint32_t slot) {
    return GDI16_HANDLE_BASE + (slot * GDI16_HANDLE_STRIDE);
}

static uint32_t hgdi16_to_slot(uint32_t h16, uint32_t *out_slot) {
    uint32_t off;
    if (h16 < GDI16_HANDLE_BASE) {
        return WOW16GDI_ERR_INVALID_HANDLE;
    }
    off = h16 - GDI16_HANDLE_BASE;
    if ((off & (GDI16_HANDLE_STRIDE - 1U)) != 0U) {
        return WOW16GDI_ERR_INVALID_HANDLE;
    }
    off /= GDI16_HANDLE_STRIDE;
    if (off >= GDI16_MAX_HANDLES) {
        return WOW16GDI_ERR_INVALID_HANDLE;
    }
    *out_slot = off;
    return WOW16GDI_OK;
}

WASM_EXPORT void wow16gdi_handles_reset(void) {
    uint32_t i;
    for (i = 0; i < GDI16_MAX_HANDLES; i++) {
        g_handle32[i] = 0U;
        g_handle_type[i] = 0U;
        g_handle_used[i] = 0U;
    }
}

WASM_EXPORT uint32_t wow16gdi_handle_alloc(uint32_t hgdi32, uint32_t obj_type) {
    uint32_t i;
    if (hgdi32 == 0U) {
        return 0U;
    }
    if (obj_type < GDI16_OBJ_PEN || obj_type > GDI16_OBJ_MEMDC) {
        return 0U;
    }
    /* Reuse existing slot if the 32-bit handle is already registered */
    for (i = 0; i < GDI16_MAX_HANDLES; i++) {
        if (g_handle_used[i] && g_handle32[i] == hgdi32) {
            g_handle_type[i] = obj_type;
            return slot_to_hgdi16(i);
        }
    }
    /* First-free scan mirrors AddToHandleTable() in meta.c */
    for (i = 0; i < GDI16_MAX_HANDLES; i++) {
        if (!g_handle_used[i]) {
            g_handle_used[i] = 1U;
            g_handle32[i] = hgdi32;
            g_handle_type[i] = obj_type;
            return slot_to_hgdi16(i);
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t wow16gdi_handle_to_32(uint32_t hgdi16) {
    uint32_t slot = 0U;
    if (hgdi16_to_slot(hgdi16, &slot) != WOW16GDI_OK) {
        return 0U;
    }
    return g_handle_used[slot] ? g_handle32[slot] : 0U;
}

WASM_EXPORT uint32_t wow16gdi_handle_get_type(uint32_t hgdi16) {
    uint32_t slot = 0U;
    if (hgdi16_to_slot(hgdi16, &slot) != WOW16GDI_OK) {
        return 0U;
    }
    return g_handle_used[slot] ? g_handle_type[slot] : 0U;
}

WASM_EXPORT uint32_t wow16gdi_handle_from_32(uint32_t hgdi32) {
    uint32_t i;
    if (hgdi32 == 0U) {
        return 0U;
    }
    for (i = 0; i < GDI16_MAX_HANDLES; i++) {
        if (g_handle_used[i] && g_handle32[i] == hgdi32) {
            return slot_to_hgdi16(i);
        }
    }
    return 0U;
}

WASM_EXPORT uint32_t wow16gdi_handle_free(uint32_t hgdi16) {
    uint32_t slot = 0U;
    if (hgdi16_to_slot(hgdi16, &slot) != WOW16GDI_OK) {
        return WOW16GDI_ERR_INVALID_HANDLE;
    }
    if (!g_handle_used[slot]) {
        return WOW16GDI_ERR_NOT_FOUND;
    }
    g_handle_used[slot] = 0U;
    g_handle32[slot] = 0U;
    g_handle_type[slot] = 0U;
    return WOW16GDI_OK;
}

WASM_EXPORT uint32_t wow16gdi_handle_count(void) {
    uint32_t i;
    uint32_t c = 0U;
    for (i = 0; i < GDI16_MAX_HANDLES; i++) {
        if (g_handle_used[i]) {
            c++;
        }
    }
    return c;
}

/* MetaDC handle tagging helpers from base/mvdm/wow16/gdi/gdi16.h */
WASM_EXPORT uint32_t wow16gdi_make_metadc(uint32_t h16) {
    return (h16 | WMF_METADCBIT) & 0xFFFFU;
}

WASM_EXPORT uint32_t wow16gdi_is_metadc(uint32_t h16) {
    return (h16 & WMF_METADCBIT) ? 1U : 0U;
}

WASM_EXPORT uint32_t wow16gdi_handle_from_metadc(uint32_t h16) {
    return (h16 & (~WMF_METADCBIT)) & 0xFFFFU;
}

WASM_EXPORT void wow16gdi_clear_buffers(void) {
    zero_bytes(g_buf, WOW16GDI_BUF_SIZE);
    zero_bytes(g_aux, WOW16GDI_AUX_SIZE);
}
