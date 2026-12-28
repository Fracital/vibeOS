/*
 * Freestanding C->WASM port of core Windows XP SP1 Video Port Driver
 * (videoprt.sys) DDC/EDID parsing, access-range validation, mode geometry,
 * IOCTL_VIDEO_* classification, and VP_STATUS <-> NTSTATUS mapping helpers.
 *
 * NT 5.1 source references:
 *   - drivers/video/ms/port/edid.c
 *   - drivers/video/ms/port/ddc.c
 *   - drivers/video/ms/port/pedid.h
 *   - drivers/video/ms/port/registry.c (VideoPortVerifyAccessRanges)
 *   - drivers/video/ms/port/videoprt.c (pVideoPortMapToNtStatus)
 *   - public/ddk/inc/video.h (VIDEO_ACCESS_RANGE)
 *   - public/ddk/inc/ntddvdeo.h (IOCTL_VIDEO_*, VIDEO_MODE_INFORMATION)
 *   - public/ddk/inc/devioctl.h (FILE_DEVICE_VIDEO, CTL_CODE)
 *   - public/sdk/inc/ntstatus.h (STATUS_*)
 *   - public/sdk/inc/winerror.h (NO_ERROR, ERROR_*)
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define VP_EXPORT __attribute__((visibility("default")))

/* EDID constants from ddc.c and edid.c */
#define EDID_1_SIZE                 128u
#define EDID_2_SIZE                 256u
#define DDC_ADDRESS_SET_OFFSET      0xA0u
#define DDC_ADDRESS_READ            0xA1u
#define DDC_ADDRESS_PD_SET_OFFSET   0xA2u
#define DDC_ADDRESS_PD_READ         0xA3u
#define DDC_ADDRESS_SET_SEGMENT     0x60u

/* Win32 VP_STATUS constants from public/sdk/inc/winerror.h */
#define VP_NO_ERROR                  0u
#define VP_ERROR_INVALID_FUNCTION    1u
#define VP_ERROR_NOT_ENOUGH_MEMORY   8u
#define VP_ERROR_DEV_NOT_EXIST       55u
#define VP_ERROR_INVALID_PARAMETER   87u
#define VP_ERROR_INSUFFICIENT_BUFFER 122u
#define VP_ERROR_MORE_DATA           234u
#define VP_ERROR_IO_PENDING          997u

/* NTSTATUS constants from public/sdk/inc/ntstatus.h */
#define VP_STATUS_SUCCESS                0x00000000u
#define VP_STATUS_BUFFER_OVERFLOW        0x80000005u
#define VP_STATUS_UNSUCCESSFUL           0xC0000001u
#define VP_STATUS_NOT_IMPLEMENTED        0xC0000002u
#define VP_STATUS_INVALID_PARAMETER      0xC000000Du
#define VP_STATUS_BUFFER_TOO_SMALL       0xC0000023u
#define VP_STATUS_INSUFFICIENT_RESOURCES 0xC000009Au
#define VP_STATUS_DEVICE_DOES_NOT_EXIST  0xC00000C0u

/* CTL_CODE definitions from public/ddk/inc/devioctl.h and ntddvdeo.h */
#define VP_FILE_DEVICE_VIDEO 0x00000023u
#define VP_CTL_CODE(fn)      ((VP_FILE_DEVICE_VIDEO << 16) | (((fn) & 0xFFFu) << 2))

#define VP_IOCTL_VIDEO_QUERY_AVAIL_MODES      VP_CTL_CODE(0x100u)
#define VP_IOCTL_VIDEO_QUERY_NUM_AVAIL_MODES  VP_CTL_CODE(0x101u)
#define VP_IOCTL_VIDEO_QUERY_CURRENT_MODE     VP_CTL_CODE(0x102u)
#define VP_IOCTL_VIDEO_SET_CURRENT_MODE       VP_CTL_CODE(0x103u)
#define VP_IOCTL_VIDEO_RESET_DEVICE           VP_CTL_CODE(0x104u)
#define VP_IOCTL_VIDEO_SET_COLOR_REGISTERS    VP_CTL_CODE(0x107u)
#define VP_IOCTL_VIDEO_MAP_VIDEO_MEMORY       VP_CTL_CODE(0x116u)
#define VP_IOCTL_VIDEO_UNMAP_VIDEO_MEMORY     VP_CTL_CODE(0x117u)
#define VP_IOCTL_VIDEO_SHARE_VIDEO_MEMORY     VP_CTL_CODE(0x11Du)
#define VP_IOCTL_VIDEO_UNSHARE_VIDEO_MEMORY   VP_CTL_CODE(0x11Eu)

/* VIDEO_MODE_INFORMATION AttributeFlags mask from ntddvdeo.h */
#define VP_VIDEO_MODE_COLOR             0x0001u
#define VP_VIDEO_MODE_GRAPHICS          0x0002u
#define VP_VIDEO_MODE_PALETTE_DRIVEN    0x0004u
#define VP_VIDEO_MODE_MANAGED_PALETTE   0x0008u
#define VP_VIDEO_MODE_INTERLACED        0x0010u
#define VP_VIDEO_MODE_NO_OFF_SCREEN     0x0020u
#define VP_VIDEO_MODE_NO_64_BIT_ACCESS  0x0040u
#define VP_VIDEO_MODE_BANKED            0x0080u
#define VP_VIDEO_MODE_LINEAR            0x0100u
#define VP_VIDEO_MODE_VALID_ATTR_MASK   0x01FFu

/* IOCTL classifier return values */
#define VP_IOCTL_CLASS_UNKNOWN              0u
#define VP_IOCTL_CLASS_QUERY_NUM_AVAIL      1u
#define VP_IOCTL_CLASS_QUERY_AVAIL          2u
#define VP_IOCTL_CLASS_SET_CURRENT_MODE     3u
#define VP_IOCTL_CLASS_QUERY_CURRENT_MODE   4u
#define VP_IOCTL_CLASS_RESET_DEVICE         5u
#define VP_IOCTL_CLASS_MAP_VIDEO_MEMORY     6u
#define VP_IOCTL_CLASS_UNMAP_VIDEO_MEMORY   7u
#define VP_IOCTL_CLASS_SHARE_VIDEO_MEMORY   8u
#define VP_IOCTL_CLASS_SET_COLOR_REGISTERS  9u
#define VP_IOCTL_CLASS_UNSHARE_VIDEO_MEMORY 10u
#define VP_IOCTL_CLASS_PORT_INTERNAL        100u
#define VP_IOCTL_CLASS_SAVE_RESTORE         101u
#define VP_IOCTL_CLASS_MINIPORT_OTHER       102u

/* Static buffers keep wasm32 stack usage small and avoid heap imports. */
static uint8_t g_edid_buf[EDID_2_SIZE];
static uint32_t g_scratch_u32[64];

static void vp_zero_u32(uint32_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0u;
    }
}

static uint32_t vp_read_u16_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t vp_read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

/* 64-bit unsigned comparison using 32-bit halves (avoids __multi3). */
static int vp_u64_cmp(uint32_t a_lo, uint32_t a_hi, uint32_t b_lo, uint32_t b_hi) {
    if (a_hi < b_hi) return -1;
    if (a_hi > b_hi) return 1;
    if (a_lo < b_lo) return -1;
    if (a_lo > b_lo) return 1;
    return 0;
}

/* Compute exclusive end = start + length, returning 0 on zero length or wrap. */
static uint32_t vp_range_end_u64(
    uint32_t start_lo,
    uint32_t start_hi,
    uint32_t length,
    uint32_t *end_lo,
    uint32_t *end_hi
) {
    uint32_t lo;
    uint32_t hi;
    if (length == 0u) {
        return 0u;
    }
    lo = start_lo + length;
    hi = start_hi + (lo < start_lo ? 1u : 0u);
    if (hi < start_hi) {
        return 0u;
    }
    *end_lo = lo;
    *end_hi = hi;
    return 1u;
}

VP_EXPORT uint8_t *videoprt_get_edid_buffer(void) {
    return g_edid_buf;
}

VP_EXPORT uint32_t *videoprt_get_scratch_u32(void) {
    return g_scratch_u32;
}

/*
 * EdidCheckSum (drivers/video/ms/port/edid.c):
 * Returns 1 if byte sum mod 256 == 0.
 */
VP_EXPORT uint32_t videoprt_edid_checksum_raw(const uint8_t *buf, uint32_t size) {
    uint32_t sum = 0u;
    uint32_t i;
    if (!buf || size == 0u) {
        return 0u;
    }
    for (i = 0u; i < size; i++) {
        sum += (uint32_t)buf[i];
    }
    return ((sum & 0xFFu) == 0u) ? 1u : 0u;
}

/*
 * DDCReadEdidSegment checksum check (drivers/video/ms/port/ddc.c):
 * Rejects all-0x00 and all-0xFF blocks in addition to sum mod 256 != 0.
 */
VP_EXPORT uint32_t videoprt_edid_checksum(const uint8_t *buf, uint32_t size) {
    uint32_t sum = 0u;
    uint32_t i;
    if (!buf || size == 0u) {
        return 0u;
    }
    for (i = 0u; i < size; i++) {
        sum += (uint32_t)buf[i];
    }
    if ((sum & 0xFFu) != 0u) {
        return 0u;
    }
    if (sum == 0u || sum == (size * 0xFFu)) {
        return 0u;
    }
    return 1u;
}

/*
 * pVideoPortIsValidEDID (drivers/video/ms/port/edid.c) for EDID 1.x (128 bytes).
 * Header bytes must be 00 FF FF FF FF FF FF 00.
 */
VP_EXPORT uint32_t videoprt_edid_is_valid_v1(const uint8_t *edid, uint32_t size) {
    if (!edid || size < EDID_1_SIZE) {
        return 0u;
    }
    if (edid[0] != 0x00u || edid[1] != 0xFFu || edid[2] != 0xFFu || edid[3] != 0xFFu ||
        edid[4] != 0xFFu || edid[5] != 0xFFu || edid[6] != 0xFFu || edid[7] != 0x00u) {
        return 0u;
    }
    return videoprt_edid_checksum_raw(edid, EDID_1_SIZE);
}

/*
 * pVideoPortGetEDIDId (drivers/video/ms/port/edid.c):
 * Decodes the 3-letter PNP manufacturer ID from bytes 8..9 (UC_OemIdentification[0..1]).
 */
VP_EXPORT uint32_t videoprt_edid_get_manufacturer_id(const uint8_t *edid, uint8_t *out3) {
    uint8_t b0;
    uint8_t b1;
    uint8_t c0;
    uint8_t c1;
    uint8_t c2;
    if (!edid) {
        return 0u;
    }
    b0 = edid[8];
    b1 = edid[9];
    c0 = (uint8_t)(0x40u + ((b0 >> 2) & 0x1Fu));
    c1 = (uint8_t)(0x40u + (((uint32_t)(b0 << 3) | (uint32_t)(b1 >> 5)) & 0x1Fu));
    c2 = (uint8_t)(0x40u + (b1 & 0x1Fu));
    if (out3) {
        out3[0] = c0;
        out3[1] = c1;
        out3[2] = c2;
    }
    return ((uint32_t)c0 << 16) | ((uint32_t)c1 << 8) | (uint32_t)c2;
}

VP_EXPORT uint32_t videoprt_edid_get_product_code(const uint8_t *edid) {
    if (!edid) return 0u;
    return vp_read_u16_le(edid + 10);
}

VP_EXPORT uint32_t videoprt_edid_get_serial(const uint8_t *edid) {
    if (!edid) return 0u;
    return vp_read_u32_le(edid + 12);
}

VP_EXPORT uint32_t videoprt_edid_get_week(const uint8_t *edid) {
    if (!edid) return 0u;
    return (uint32_t)edid[16];
}

VP_EXPORT uint32_t videoprt_edid_get_year(const uint8_t *edid) {
    if (!edid) return 0u;
    return 1990u + (uint32_t)edid[17];
}

VP_EXPORT uint32_t videoprt_edid_get_version(const uint8_t *edid) {
    if (!edid) return 0u;
    return (uint32_t)edid[18];
}

VP_EXPORT uint32_t videoprt_edid_get_revision(const uint8_t *edid) {
    if (!edid) return 0u;
    return (uint32_t)edid[19];
}

VP_EXPORT uint32_t videoprt_edid_get_video_input(const uint8_t *edid) {
    if (!edid) return 0u;
    return (uint32_t)edid[20];
}

VP_EXPORT uint32_t videoprt_edid_get_width_cm(const uint8_t *edid) {
    if (!edid) return 0u;
    return (uint32_t)edid[21];
}

VP_EXPORT uint32_t videoprt_edid_get_height_cm(const uint8_t *edid) {
    if (!edid) return 0u;
    return (uint32_t)edid[22];
}

VP_EXPORT uint32_t videoprt_edid_get_established_timings(const uint8_t *edid) {
    if (!edid) return 0u;
    return ((uint32_t)edid[35] << 16) |
           ((uint32_t)edid[36] << 8) |
           (uint32_t)edid[37];
}

/*
 * Parse a 18-byte detailed timing descriptor at slot 0..3 (offsets 54, 72, 90, 108).
 * Reference: pedid.h DETAILED_TIMING_DESCRIPTION and VideoPortIsMonitorDescriptor
 * in edid.c. Note: real VESA EDID 1.x stores pixel clock little-endian in 10 kHz
 * units (pedid.h GET_DETAIL_PIXEL_CLOCK swapped the bytes).
 *
 * out[0] = pixel_clock_khz
 * out[1] = h_active
 * out[2] = h_blanking
 * out[3] = v_active
 * out[4] = v_blanking
 * out[5] = refresh_hz (rounded integer)
 * out[6] = h_size_mm | (v_size_mm << 16)
 * out[7] = flags (interlaced/sync/stereo)
 */
VP_EXPORT uint32_t videoprt_edid_parse_detailed_timing(
    const uint8_t *edid,
    uint32_t slot,
    uint32_t *out
) {
    const uint8_t *d;
    uint32_t pclk_raw;
    uint32_t pclk_khz;
    uint32_t h_active;
    uint32_t h_blank;
    uint32_t v_active;
    uint32_t v_blank;
    uint32_t h_total;
    uint32_t v_total;
    uint32_t pixels_per_frame;
    uint32_t refresh_hz;
    uint32_t h_mm;
    uint32_t v_mm;

    if (!edid || !out || slot >= 4u) {
        return 0u;
    }
    vp_zero_u32(out, 8u);

    d = edid + 54u + (slot * 18u);
    /* First two bytes 0x0000 mark a monitor descriptor, not a timing block. */
    if (d[0] == 0u && d[1] == 0u) {
        return 0u;
    }

    pclk_raw = vp_read_u16_le(d);
    pclk_khz = pclk_raw * 10u;

    h_active = (uint32_t)d[2] | (((uint32_t)d[4] & 0xF0u) << 4);
    h_blank  = (uint32_t)d[3] | (((uint32_t)d[4] & 0x0Fu) << 8);
    v_active = (uint32_t)d[5] | (((uint32_t)d[7] & 0xF0u) << 4);
    v_blank  = (uint32_t)d[6] | (((uint32_t)d[7] & 0x0Fu) << 8);

    h_total = h_active + h_blank;
    v_total = v_active + v_blank;
    refresh_hz = 0u;
    if (h_total > 0u && v_total > 0u) {
        pixels_per_frame = h_total * v_total;
        /* Max pixel_clock_hz = 65535 * 10000 = 655,350,000, fits in uint32_t. */
        refresh_hz = (pclk_raw * 10000u + (pixels_per_frame / 2u)) / pixels_per_frame;
    }

    h_mm = (uint32_t)d[12] | (((uint32_t)d[14] & 0xF0u) << 4);
    v_mm = (uint32_t)d[13] | (((uint32_t)d[14] & 0x0Fu) << 8);

    out[0] = pclk_khz;
    out[1] = h_active;
    out[2] = h_blank;
    out[3] = v_active;
    out[4] = v_blank;
    out[5] = refresh_hz;
    out[6] = h_mm | (v_mm << 16);
    out[7] = (uint32_t)d[17];
    return 1u;
}

/*
 * Parse a complete EDID 1.x block into a 16-dword summary buffer:
 *   out[0]  = 1 if valid header+checksum, else 0
 *   out[1]  = packed 3-letter PNP ID ((c0<<16)|(c1<<8)|c2)
 *   out[2]  = product code (LE16)
 *   out[3]  = serial number (LE32)
 *   out[4]  = week of manufacture
 *   out[5]  = year of manufacture (1990 + byte 17)
 *   out[6]  = (version << 8) | revision
 *   out[7]  = video input definition byte
 *   out[8]  = width cm
 *   out[9]  = height cm
 *   out[10] = established timings (24-bit mask)
 *   out[11] = preferred mode pixel clock kHz
 *   out[12] = preferred mode H active
 *   out[13] = preferred mode V active
 *   out[14] = preferred mode H blank | (V blank << 16)
 *   out[15] = preferred mode refresh Hz
 */
VP_EXPORT uint32_t videoprt_edid_parse_v1(const uint8_t *edid, uint32_t size, uint32_t *out) {
    uint32_t dt[8];
    if (!out) {
        return 0u;
    }
    vp_zero_u32(out, 16u);
    if (!videoprt_edid_is_valid_v1(edid, size)) {
        return 0u;
    }

    out[0]  = 1u;
    out[1]  = videoprt_edid_get_manufacturer_id(edid, (uint8_t *)0);
    out[2]  = videoprt_edid_get_product_code(edid);
    out[3]  = videoprt_edid_get_serial(edid);
    out[4]  = videoprt_edid_get_week(edid);
    out[5]  = videoprt_edid_get_year(edid);
    out[6]  = (videoprt_edid_get_version(edid) << 8) | videoprt_edid_get_revision(edid);
    out[7]  = videoprt_edid_get_video_input(edid);
    out[8]  = videoprt_edid_get_width_cm(edid);
    out[9]  = videoprt_edid_get_height_cm(edid);
    out[10] = videoprt_edid_get_established_timings(edid);

    if (videoprt_edid_parse_detailed_timing(edid, 0u, dt)) {
        out[11] = dt[0];
        out[12] = dt[1];
        out[13] = dt[3];
        out[14] = dt[2] | (dt[4] << 16);
        out[15] = dt[5];
    }
    return 1u;
}

/*
 * VIDEO_ACCESS_RANGE validation (public/ddk/inc/video.h, registry.c).
 * Validates non-zero length, no 64-bit address wrap, and x86 I/O port bound.
 */
VP_EXPORT uint32_t videoprt_range_is_valid(
    uint32_t start_lo,
    uint32_t start_hi,
    uint32_t length,
    uint32_t in_io_space,
    uint32_t visible,
    uint32_t shareable
) {
    uint32_t end_lo;
    uint32_t end_hi;
    (void)visible;
    (void)shareable;

    if (!vp_range_end_u64(start_lo, start_hi, length, &end_lo, &end_hi)) {
        return 0u;
    }
    if (in_io_space != 0u) {
        /* x86 I/O port space is 0x0000..0xFFFF. */
        if (start_hi != 0u || end_hi != 0u || end_lo > 0x10000u) {
            return 0u;
        }
    }
    return 1u;
}

/*
 * Returns:
 *   0 = no conflict
 *   1 = conflict (same space, overlapping, not both shareable)
 *   2 = invalid range (zero length or overflow)
 */
VP_EXPORT uint32_t videoprt_range_conflicts(
    uint32_t a_lo, uint32_t a_hi, uint32_t a_len, uint32_t a_io, uint32_t a_share,
    uint32_t b_lo, uint32_t b_hi, uint32_t b_len, uint32_t b_io, uint32_t b_share
) {
    uint32_t a_end_lo;
    uint32_t a_end_hi;
    uint32_t b_end_lo;
    uint32_t b_end_hi;

    if (!vp_range_end_u64(a_lo, a_hi, a_len, &a_end_lo, &a_end_hi)) {
        return 2u;
    }
    if (!vp_range_end_u64(b_lo, b_hi, b_len, &b_end_lo, &b_end_hi)) {
        return 2u;
    }
    if ((a_io != 0u) != (b_io != 0u)) {
        return 0u;
    }
    if (a_share != 0u && b_share != 0u) {
        return 0u;
    }
    if (vp_u64_cmp(a_lo, a_hi, b_end_lo, b_end_hi) < 0 &&
        vp_u64_cmp(b_lo, b_hi, a_end_lo, a_end_hi) < 0) {
        return 1u;
    }
    return 0u;
}

/*
 * Returns 1 if inner range is fully contained within outer range in the same space.
 */
VP_EXPORT uint32_t videoprt_range_contains(
    uint32_t outer_lo, uint32_t outer_hi, uint32_t outer_len, uint32_t outer_io,
    uint32_t inner_lo, uint32_t inner_hi, uint32_t inner_len, uint32_t inner_io
) {
    uint32_t outer_end_lo;
    uint32_t outer_end_hi;
    uint32_t inner_end_lo;
    uint32_t inner_end_hi;

    if ((outer_io != 0u) != (inner_io != 0u)) {
        return 0u;
    }
    if (!vp_range_end_u64(outer_lo, outer_hi, outer_len, &outer_end_lo, &outer_end_hi)) {
        return 0u;
    }
    if (!vp_range_end_u64(inner_lo, inner_hi, inner_len, &inner_end_lo, &inner_end_hi)) {
        return 0u;
    }
    if (vp_u64_cmp(outer_lo, outer_hi, inner_lo, inner_hi) <= 0 &&
        vp_u64_cmp(inner_end_lo, inner_end_hi, outer_end_lo, outer_end_hi) <= 0) {
        return 1u;
    }
    return 0u;
}

/*
 * Validate an array of VIDEO_ACCESS_RANGE descriptors, each packed as 6 uint32_t:
 *   [0] start_lo, [1] start_hi, [2] length, [3] in_io_space, [4] visible, [5] shareable
 * Matches VideoPortVerifyAccessRanges return codes (NO_ERROR or ERROR_INVALID_PARAMETER).
 */
VP_EXPORT uint32_t videoprt_validate_access_ranges(const uint32_t *ranges, uint32_t count) {
    uint32_t i;
    uint32_t j;
    if (count == 0u) {
        return VP_NO_ERROR;
    }
    if (!ranges) {
        return VP_ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < count; i++) {
        const uint32_t *r = ranges + (i * 6u);
        if (!videoprt_range_is_valid(r[0], r[1], r[2], r[3], r[4], r[5])) {
            return VP_ERROR_INVALID_PARAMETER;
        }
    }
    for (i = 0u; i < count; i++) {
        const uint32_t *a = ranges + (i * 6u);
        for (j = i + 1u; j < count; j++) {
            const uint32_t *b = ranges + (j * 6u);
            if (videoprt_range_conflicts(
                    a[0], a[1], a[2], a[3], a[5],
                    b[0], b[1], b[2], b[3], b[5]) != 0u) {
                return VP_ERROR_INVALID_PARAMETER;
            }
        }
    }
    return VP_NO_ERROR;
}

/*
 * Scanline pitch calculator for VIDEO_MODE_INFORMATION.
 * Aligns row bytes to 4, 8, or 16 bytes (also accepts 1 or 2; 0 defaults to 4).
 * Returns 0 on invalid parameters or 32-bit overflow.
 */
VP_EXPORT uint32_t videoprt_calc_scanline_bytes(
    uint32_t width,
    uint32_t bits_per_pixel,
    uint32_t planes,
    uint32_t align_bytes
) {
    uint32_t total_bits;
    uint32_t raw_bytes;
    uint32_t mask;

    if (width == 0u || bits_per_pixel == 0u || planes == 0u) {
        return 0u;
    }
    if (align_bytes == 0u) {
        align_bytes = 4u;
    }
    if (align_bytes != 1u && align_bytes != 2u &&
        align_bytes != 4u && align_bytes != 8u && align_bytes != 16u) {
        return 0u;
    }
    /* Overflow-checked width * bits_per_pixel. */
    if (width > (0xFFFFFFFFu / bits_per_pixel)) {
        return 0u;
    }
    total_bits = width * bits_per_pixel;
    /* Wait: for planar modes (e.g. 4-plane 1bpp VGA), planes divide into separate bitplanes;
     * for packed modes planes == 1. Per scanline across planes: ceil(width*bpp/8) * planes. */
    raw_bytes = (total_bits / 8u) + ((total_bits % 8u) != 0u ? 1u : 0u);
    if (raw_bytes > (0xFFFFFFFFu / planes)) {
        return 0u;
    }
    raw_bytes *= planes;

    mask = align_bytes - 1u;
    if (raw_bytes > (0xFFFFFFFFu - mask)) {
        return 0u;
    }
    return (raw_bytes + mask) & ~mask;
}

/*
 * Total framebuffer size in bytes for a given mode and scanline alignment.
 * Returns 0 on invalid parameters or 32-bit overflow.
 */
VP_EXPORT uint32_t videoprt_calc_framebuffer_bytes(
    uint32_t width,
    uint32_t height,
    uint32_t bits_per_pixel,
    uint32_t planes,
    uint32_t align_bytes
) {
    uint32_t stride;
    if (height == 0u) {
        return 0u;
    }
    stride = videoprt_calc_scanline_bytes(width, bits_per_pixel, planes, align_bytes);
    if (stride == 0u) {
        return 0u;
    }
    if (stride > (0xFFFFFFFFu / height)) {
        return 0u;
    }
    return stride * height;
}

/*
 * Validate core fields of VIDEO_MODE_INFORMATION (public/ddk/inc/ntddvdeo.h).
 * Returns VP_NO_ERROR (0) if valid, else VP_ERROR_INVALID_PARAMETER (87).
 */
VP_EXPORT uint32_t videoprt_validate_mode_info(
    uint32_t width,
    uint32_t height,
    uint32_t stride,
    uint32_t planes,
    uint32_t bits_per_plane,
    uint32_t frequency,
    uint32_t attr_flags
) {
    uint32_t min_stride;
    if (width == 0u || height == 0u || stride == 0u) {
        return VP_ERROR_INVALID_PARAMETER;
    }
    if (planes != 1u && planes != 4u) {
        return VP_ERROR_INVALID_PARAMETER;
    }
    if (bits_per_plane != 1u && bits_per_plane != 2u && bits_per_plane != 4u &&
        bits_per_plane != 8u && bits_per_plane != 15u && bits_per_plane != 16u &&
        bits_per_plane != 24u && bits_per_plane != 32u) {
        return VP_ERROR_INVALID_PARAMETER;
    }
    if (frequency > 500u) {
        return VP_ERROR_INVALID_PARAMETER;
    }
    if ((attr_flags & ~VP_VIDEO_MODE_VALID_ATTR_MASK) != 0u) {
        return VP_ERROR_INVALID_PARAMETER;
    }
    min_stride = videoprt_calc_scanline_bytes(width, bits_per_plane, planes, 1u);
    if (min_stride == 0u || stride < min_stride) {
        return VP_ERROR_INVALID_PARAMETER;
    }
    if (stride > (0xFFFFFFFFu / height)) {
        return VP_ERROR_INVALID_PARAMETER;
    }
    return VP_NO_ERROR;
}

/*
 * Extract IOCTL function code if device type is FILE_DEVICE_VIDEO (0x23).
 * Returns 0xFFFFFFFF for non-video IOCTLs.
 */
VP_EXPORT uint32_t videoprt_ioctl_function(uint32_t ioctl_code) {
    if (((ioctl_code >> 16) & 0xFFFFu) != VP_FILE_DEVICE_VIDEO) {
        return 0xFFFFFFFFu;
    }
    return (ioctl_code >> 2) & 0x0FFFu;
}

/*
 * Classify IOCTL_VIDEO_* codes from public/ddk/inc/ntddvdeo.h.
 */
VP_EXPORT uint32_t videoprt_classify_ioctl(uint32_t ioctl_code) {
    uint32_t fn;
    switch (ioctl_code) {
    case VP_IOCTL_VIDEO_QUERY_NUM_AVAIL_MODES:  return VP_IOCTL_CLASS_QUERY_NUM_AVAIL;
    case VP_IOCTL_VIDEO_QUERY_AVAIL_MODES:      return VP_IOCTL_CLASS_QUERY_AVAIL;
    case VP_IOCTL_VIDEO_SET_CURRENT_MODE:       return VP_IOCTL_CLASS_SET_CURRENT_MODE;
    case VP_IOCTL_VIDEO_QUERY_CURRENT_MODE:     return VP_IOCTL_CLASS_QUERY_CURRENT_MODE;
    case VP_IOCTL_VIDEO_RESET_DEVICE:           return VP_IOCTL_CLASS_RESET_DEVICE;
    case VP_IOCTL_VIDEO_MAP_VIDEO_MEMORY:       return VP_IOCTL_CLASS_MAP_VIDEO_MEMORY;
    case VP_IOCTL_VIDEO_UNMAP_VIDEO_MEMORY:     return VP_IOCTL_CLASS_UNMAP_VIDEO_MEMORY;
    case VP_IOCTL_VIDEO_SHARE_VIDEO_MEMORY:     return VP_IOCTL_CLASS_SHARE_VIDEO_MEMORY;
    case VP_IOCTL_VIDEO_SET_COLOR_REGISTERS:    return VP_IOCTL_CLASS_SET_COLOR_REGISTERS;
    case VP_IOCTL_VIDEO_UNSHARE_VIDEO_MEMORY:   return VP_IOCTL_CLASS_UNSHARE_VIDEO_MEMORY;
    default:
        break;
    }
    /* Non-standard method/access is rejected. */
    if ((ioctl_code & 0x0000C003u) != 0u) {
        return VP_IOCTL_CLASS_UNKNOWN;
    }
    fn = videoprt_ioctl_function(ioctl_code);
    if (fn <= 0x0Bu) {
        return VP_IOCTL_CLASS_PORT_INTERNAL;
    }
    if (fn == 0x80u || fn == 0x81u) {
        return VP_IOCTL_CLASS_SAVE_RESTORE;
    }
    if (fn >= 0x100u && fn <= 0x127u) {
        return VP_IOCTL_CLASS_MINIPORT_OTHER;
    }
    return VP_IOCTL_CLASS_UNKNOWN;
}

/*
 * Returns 1 if IOCTL is handled strictly by videoprt.sys (0x00..0x0B).
 */
VP_EXPORT uint32_t videoprt_ioctl_is_port_only(uint32_t ioctl_code) {
    return (videoprt_classify_ioctl(ioctl_code) == VP_IOCTL_CLASS_PORT_INTERNAL) ? 1u : 0u;
}

/*
 * Returns 1 if IOCTL is dispatched to the video miniport driver.
 */
VP_EXPORT uint32_t videoprt_ioctl_requires_miniport(uint32_t ioctl_code) {
    uint32_t cls = videoprt_classify_ioctl(ioctl_code);
    return (cls != VP_IOCTL_CLASS_UNKNOWN && cls != VP_IOCTL_CLASS_PORT_INTERNAL) ? 1u : 0u;
}

/*
 * pVideoPortMapToNtStatus (drivers/video/ms/port/videoprt.c):
 * Maps Win32 VP_STATUS error codes to NTSTATUS values.
 */
VP_EXPORT uint32_t videoprt_vp_status_to_ntstatus(uint32_t vp_status) {
    switch (vp_status) {
    case VP_ERROR_INVALID_FUNCTION:     return VP_STATUS_NOT_IMPLEMENTED;
    case VP_ERROR_NOT_ENOUGH_MEMORY:    return VP_STATUS_INSUFFICIENT_RESOURCES;
    case VP_ERROR_INVALID_PARAMETER:    return VP_STATUS_INVALID_PARAMETER;
    case VP_ERROR_INSUFFICIENT_BUFFER:  return VP_STATUS_BUFFER_TOO_SMALL;
    case VP_ERROR_MORE_DATA:            return VP_STATUS_BUFFER_OVERFLOW;
    case VP_ERROR_DEV_NOT_EXIST:        return VP_STATUS_DEVICE_DOES_NOT_EXIST;
    case VP_ERROR_IO_PENDING:           return VP_STATUS_SUCCESS;
    case VP_NO_ERROR:                   return VP_STATUS_SUCCESS;
    default:                            return VP_STATUS_UNSUCCESSFUL;
    }
}

/*
 * Inverse mapping of pVideoPortMapToNtStatus (NTSTATUS -> VP_STATUS).
 */
VP_EXPORT uint32_t videoprt_ntstatus_to_vp_status(uint32_t nt_status) {
    switch (nt_status) {
    case VP_STATUS_SUCCESS:                 return VP_NO_ERROR;
    case VP_STATUS_NOT_IMPLEMENTED:         return VP_ERROR_INVALID_FUNCTION;
    case VP_STATUS_INSUFFICIENT_RESOURCES:  return VP_ERROR_NOT_ENOUGH_MEMORY;
    case VP_STATUS_INVALID_PARAMETER:       return VP_ERROR_INVALID_PARAMETER;
    case VP_STATUS_BUFFER_TOO_SMALL:        return VP_ERROR_INSUFFICIENT_BUFFER;
    case VP_STATUS_BUFFER_OVERFLOW:         return VP_ERROR_MORE_DATA;
    case VP_STATUS_DEVICE_DOES_NOT_EXIST:   return VP_ERROR_DEV_NOT_EXIST;
    default:                                return VP_ERROR_INVALID_PARAMETER;
    }
}
