/*
 * Modern Windows GIF87a/GIF89a container parser and LZW image decoder
 * for standalone freestanding wasm32.
 *
 * Backing libraries:
 *   - windowscodecs.dll (WIC GIF decoder core)
 *   - gdiplus.dll (GDI+ GIF frame/metadata decoding)
 *
 * Specifications:
 *   - CompuServe Graphics Interchange Format Version 87a (1987)
 *   - CompuServe Graphics Interchange Format Version 89a (1989)
 *     - Header: "GIF87a" / "GIF89a" (6 bytes)
 *     - Logical Screen Descriptor (7 bytes)
 *     - Global Color Table / Local Color Table (3 * 2^(N+1) bytes)
 *     - Graphic Control Extension (0x21 0xF9): disposal, user input,
 *       transparency flag/index, delay in centiseconds
 *     - Application Extension (0x21 0xFF): NETSCAPE2.0 loop count
 *     - Comment Extension (0x21 0xFE): sub-block skip and count
 *     - Plain Text Extension (0x21 0x01): sub-block skip
 *     - Image Descriptor (0x2C): left, top, width, height, LCT, interlace
 *     - Variable-width LZW (2..8 bit min code size, 12-bit max 4096 dict,
 *       clear code, EOI code, KwKwK handling, 4-pass interlace mapping)
 *     - Indexed-to-RGBA32 conversion with optional transparency
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;

/* ---- Status / error codes ---- */

#define GIF_OK                  0
#define GIF_ERR_INVALID        -1
#define GIF_ERR_BUFFER_SMALL   -2
#define GIF_ERR_BAD_SIG        -3
#define GIF_ERR_TRUNCATED      -4
#define GIF_ERR_BAD_HEADER     -5
#define GIF_ERR_BAD_DIM        -6
#define GIF_ERR_BAD_BLOCK      -7
#define GIF_ERR_BAD_EXT        -8
#define GIF_ERR_BAD_LZW        -9
#define GIF_ERR_OVERFLOW       -10
#define GIF_ERR_BAD_INDEX      -11
#define GIF_ERR_NOT_PARSED     -12
#define GIF_ERR_TOO_MANY       -13

/* ---- Format constants ---- */

#define GIF_HEADER_LEN          6u
#define GIF_LSD_LEN             7u
#define GIF_IMG_DESC_LEN        9u
#define GIF_INTRODUCER_EXT      0x21u
#define GIF_INTRODUCER_IMG      0x2Cu
#define GIF_TRAILER             0x3Bu

#define GIF_EXT_PLAIN_TEXT      0x01u
#define GIF_EXT_GCE             0xF9u
#define GIF_EXT_COMMENT         0xFEu
#define GIF_EXT_APP             0xFFu

#define GIF_LZW_MAX_BITS        12u
#define GIF_LZW_MAX_CODES       4096u
#define GIF_CODE_NONE           0xFFFFu

#define GIF_MAX_FRAMES          128u
#define GIF_MAX_COLORS          256u
#define GIF_SCRATCH_IN_CAP      65536u
#define GIF_SCRATCH_IDX_CAP     65536u
#define GIF_SCRATCH_RGBA_CAP    262144u

/* ---- Parsed structures ---- */

typedef struct {
    WORD  left;
    WORD  top;
    WORD  width;
    WORD  height;
    BYTE  packed;
    BYTE  interlaced;
    BYTE  has_lct;
    BYTE  lct_sorted;
    DWORD lct_count;
    DWORD lct_offset;
    BYTE  lzw_min_code_size;
    DWORD data_offset;
    DWORD data_end;
    DWORD data_bytes;
    /* Associated Graphic Control Extension */
    BYTE  has_gce;
    BYTE  disposal_method;
    BYTE  user_input;
    BYTE  has_transparent;
    BYTE  transparent_index;
    WORD  delay_cs;
} GifFrame;

typedef struct {
    BYTE  parsed;
    BYTE  version; /* 87 or 89 */
    BYTE  trailer_found;
    WORD  screen_width;
    WORD  screen_height;
    BYTE  lsd_packed;
    BYTE  has_gct;
    BYTE  color_resolution;
    BYTE  gct_sorted;
    BYTE  bg_color_index;
    BYTE  pixel_aspect_ratio;
    DWORD gct_count;
    DWORD gct_offset;
    BYTE  has_netscape_loop;
    WORD  netscape_loop_count;
    DWORD comment_count;
    DWORD app_ext_count;
    DWORD frame_count;
    DWORD last_src_len;
    const BYTE *last_src_ptr;
} GifInfo;

/* ---- Static state (zero heap, zero imports) ---- */

static GifInfo  g_info;
static GifFrame g_frames[GIF_MAX_FRAMES];
static BYTE     g_gct[GIF_MAX_COLORS * 3u];

/* Static LZW dictionary and decode stack (avoids 64 KiB wasm32 stack limit) */
static WORD g_lzw_prefix[GIF_LZW_MAX_CODES];
static BYTE g_lzw_suffix[GIF_LZW_MAX_CODES];
static BYTE g_lzw_stack[GIF_LZW_MAX_CODES];

/* Static scratch buffers for JS callers */
static BYTE g_scratch_in[GIF_SCRATCH_IN_CAP];
static BYTE g_scratch_idx[GIF_SCRATCH_IDX_CAP];
static BYTE g_scratch_rgba[GIF_SCRATCH_RGBA_CAP];

/* ---- Freestanding helpers (prevent clang memcpy/memset emission) ---- */

INTERNAL void gif_zero_bytes(BYTE *dst, DWORD len) {
    DWORD i;
    for (i = 0; i < len; ++i) {
        dst[i] = 0u;
        __asm__ volatile("" : : "r"(dst + i) : "memory");
    }
}

INTERNAL void gif_copy_bytes(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    for (i = 0; i < len; ++i) {
        dst[i] = src[i];
        __asm__ volatile("" : : "r"(dst + i) : "memory");
    }
}

INTERNAL WORD gif_read_le16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8u));
}

INTERNAL BYTE gif_bytes_eq(const BYTE *a, const char *b, DWORD len) {
    DWORD i;
    for (i = 0; i < len; ++i) {
        if (a[i] != (BYTE)b[i]) {
            return 0u;
        }
    }
    return 1u;
}

INTERNAL DWORD gif_color_table_entries(BYTE packed) {
    return 1u << ((DWORD)(packed & 0x07u) + 1u);
}

/* ---- Sub-block skipping helper ---- */

INTERNAL LONG gif_skip_subblocks(const BYTE *data, DWORD len, DWORD *pos_io,
                                 DWORD *total_bytes_out) {
    DWORD pos = *pos_io;
    DWORD total = 0u;
    for (;;) {
        BYTE block_len;
        if (pos >= len) {
            return GIF_ERR_TRUNCATED;
        }
        block_len = data[pos++];
        if (block_len == 0u) {
            break;
        }
        if ((DWORD)block_len > len - pos) {
            return GIF_ERR_TRUNCATED;
        }
        total += (DWORD)block_len;
        pos += (DWORD)block_len;
    }
    *pos_io = pos;
    if (total_bytes_out != NULL) {
        *total_bytes_out = total;
    }
    return GIF_OK;
}

/* ---- Interlace pass row mapping ---- */

/*
 * GIF89a Appendix E: 4-pass interlace order:
 *   Pass 0: start = 0, step = 8
 *   Pass 1: start = 4, step = 8
 *   Pass 2: start = 2, step = 4
 *   Pass 3: start = 1, step = 2
 */
WASM_EXPORT DWORD gif_interlace_row(DWORD logical_row, DWORD height) {
    static const DWORD start_row[4] = { 0u, 4u, 2u, 1u };
    static const DWORD step_row[4]  = { 8u, 8u, 4u, 2u };
    DWORD row_cursor = 0u;
    DWORD pass;

    if (height == 0u || logical_row >= height) {
        return logical_row;
    }
    for (pass = 0u; pass < 4u; ++pass) {
        DWORD s = start_row[pass];
        DWORD st = step_row[pass];
        DWORD count;
        if (s >= height) {
            continue;
        }
        count = ((height - 1u - s) / st) + 1u;
        if (logical_row < row_cursor + count) {
            return s + (logical_row - row_cursor) * st;
        }
        row_cursor += count;
    }
    return logical_row;
}

/* ---- Header check ---- */

WASM_EXPORT LONG gif_check_header(const BYTE *data, DWORD len) {
    if (data == NULL) {
        return GIF_ERR_INVALID;
    }
    if (len < GIF_HEADER_LEN) {
        return GIF_ERR_TRUNCATED;
    }
    if (gif_bytes_eq(data, "GIF87a", 6u)) {
        return 87;
    }
    if (gif_bytes_eq(data, "GIF89a", 6u)) {
        return 89;
    }
    return GIF_ERR_BAD_SIG;
}

/* ---- Container parser ---- */

INTERNAL void gif_reset_state(void) {
    gif_zero_bytes((BYTE *)&g_info, (DWORD)sizeof(g_info));
    gif_zero_bytes((BYTE *)g_frames, (DWORD)sizeof(g_frames));
    gif_zero_bytes(g_gct, (DWORD)sizeof(g_gct));
}

WASM_EXPORT LONG gif_parse(const BYTE *data, DWORD len) {
    LONG ver;
    DWORD pos;
    BYTE pending_has_gce = 0u;
    BYTE pending_disposal = 0u;
    BYTE pending_user_input = 0u;
    BYTE pending_has_trans = 0u;
    BYTE pending_trans_idx = 0u;
    WORD pending_delay_cs = 0u;

    if (data == NULL) {
        return GIF_ERR_INVALID;
    }
    gif_reset_state();

    ver = gif_check_header(data, len);
    if (ver < 0) {
        return ver;
    }
    if (len < GIF_HEADER_LEN + GIF_LSD_LEN) {
        return GIF_ERR_TRUNCATED;
    }

    pos = GIF_HEADER_LEN;
    g_info.version = (BYTE)ver;
    g_info.screen_width = gif_read_le16(data + pos);
    g_info.screen_height = gif_read_le16(data + pos + 2u);
    g_info.lsd_packed = data[pos + 4u];
    g_info.bg_color_index = data[pos + 5u];
    g_info.pixel_aspect_ratio = data[pos + 6u];
    pos += GIF_LSD_LEN;

    g_info.has_gct = (BYTE)((g_info.lsd_packed >> 7u) & 0x01u);
    g_info.color_resolution = (BYTE)(((g_info.lsd_packed >> 4u) & 0x07u) + 1u);
    g_info.gct_sorted = (BYTE)((g_info.lsd_packed >> 3u) & 0x01u);

    if (g_info.has_gct) {
        DWORD count = gif_color_table_entries(g_info.lsd_packed);
        DWORD table_bytes = count * 3u;
        if (table_bytes > len - pos) {
            return GIF_ERR_TRUNCATED;
        }
        g_info.gct_count = count;
        g_info.gct_offset = pos;
        gif_copy_bytes(g_gct, data + pos, table_bytes);
        pos += table_bytes;
    }

    while (pos < len) {
        BYTE intro = data[pos++];
        if (intro == GIF_TRAILER) {
            g_info.trailer_found = 1u;
            break;
        } else if (intro == GIF_INTRODUCER_EXT) {
            BYTE label;
            if (pos >= len) {
                return GIF_ERR_TRUNCATED;
            }
            label = data[pos++];
            if (label == GIF_EXT_GCE) {
                BYTE block_len;
                BYTE packed;
                if (pos >= len) {
                    return GIF_ERR_TRUNCATED;
                }
                block_len = data[pos++];
                if (block_len != 4u) {
                    return GIF_ERR_BAD_EXT;
                }
                if (4u > len - pos) {
                    return GIF_ERR_TRUNCATED;
                }
                packed = data[pos];
                pending_has_gce = 1u;
                pending_disposal = (BYTE)((packed >> 2u) & 0x07u);
                pending_user_input = (BYTE)((packed >> 1u) & 0x01u);
                pending_has_trans = (BYTE)(packed & 0x01u);
                pending_delay_cs = gif_read_le16(data + pos + 1u);
                pending_trans_idx = data[pos + 3u];
                pos += 4u;
                {
                    LONG rc = gif_skip_subblocks(data, len, &pos, NULL);
                    if (rc < 0) {
                        return rc;
                    }
                }
            } else if (label == GIF_EXT_APP) {
                BYTE block_len;
                BYTE is_netscape = 0u;
                if (pos >= len) {
                    return GIF_ERR_TRUNCATED;
                }
                block_len = data[pos++];
                if ((DWORD)block_len > len - pos) {
                    return GIF_ERR_TRUNCATED;
                }
                if (block_len == 11u) {
                    if (gif_bytes_eq(data + pos, "NETSCAPE2.0", 11u) ||
                        gif_bytes_eq(data + pos, "ANIMEXTS1.0", 11u)) {
                        is_netscape = 1u;
                    }
                }
                pos += (DWORD)block_len;
                g_info.app_ext_count += 1u;

                /* Read application extension sub-blocks */
                for (;;) {
                    BYTE sb_len;
                    if (pos >= len) {
                        return GIF_ERR_TRUNCATED;
                    }
                    sb_len = data[pos++];
                    if (sb_len == 0u) {
                        break;
                    }
                    if ((DWORD)sb_len > len - pos) {
                        return GIF_ERR_TRUNCATED;
                    }
                    if (is_netscape && sb_len == 3u && data[pos] == 0x01u) {
                        g_info.has_netscape_loop = 1u;
                        g_info.netscape_loop_count = gif_read_le16(data + pos + 1u);
                    }
                    pos += (DWORD)sb_len;
                }
            } else if (label == GIF_EXT_COMMENT) {
                LONG rc = gif_skip_subblocks(data, len, &pos, NULL);
                if (rc < 0) {
                    return rc;
                }
                g_info.comment_count += 1u;
            } else {
                /* Plain Text (0x01) or unknown extension: skip sub-blocks */
                LONG rc = gif_skip_subblocks(data, len, &pos, NULL);
                if (rc < 0) {
                    return rc;
                }
            }
        } else if (intro == GIF_INTRODUCER_IMG) {
            GifFrame *f;
            DWORD data_bytes = 0u;
            LONG rc;

            if (GIF_IMG_DESC_LEN > len - pos) {
                return GIF_ERR_TRUNCATED;
            }
            if (g_info.frame_count >= GIF_MAX_FRAMES) {
                return GIF_ERR_TOO_MANY;
            }

            f = &g_frames[g_info.frame_count];
            f->left = gif_read_le16(data + pos);
            f->top = gif_read_le16(data + pos + 2u);
            f->width = gif_read_le16(data + pos + 4u);
            f->height = gif_read_le16(data + pos + 6u);
            f->packed = data[pos + 8u];
            pos += GIF_IMG_DESC_LEN;

            if (f->width == 0u || f->height == 0u) {
                return GIF_ERR_BAD_DIM;
            }

            f->has_lct = (BYTE)((f->packed >> 7u) & 0x01u);
            f->interlaced = (BYTE)((f->packed >> 6u) & 0x01u);
            f->lct_sorted = (BYTE)((f->packed >> 5u) & 0x01u);

            if (f->has_lct) {
                DWORD count = gif_color_table_entries(f->packed);
                DWORD table_bytes = count * 3u;
                if (table_bytes > len - pos) {
                    return GIF_ERR_TRUNCATED;
                }
                f->lct_count = count;
                f->lct_offset = pos;
                pos += table_bytes;
            }

            if (pos >= len) {
                return GIF_ERR_TRUNCATED;
            }
            f->lzw_min_code_size = data[pos++];
            if (f->lzw_min_code_size < 2u || f->lzw_min_code_size > 8u) {
                return GIF_ERR_BAD_LZW;
            }

            f->data_offset = pos;
            rc = gif_skip_subblocks(data, len, &pos, &data_bytes);
            if (rc < 0) {
                return rc;
            }
            f->data_end = pos;
            f->data_bytes = data_bytes;

            f->has_gce = pending_has_gce;
            f->disposal_method = pending_disposal;
            f->user_input = pending_user_input;
            f->has_transparent = pending_has_trans;
            f->transparent_index = pending_trans_idx;
            f->delay_cs = pending_delay_cs;

            /* Clear pending GCE for the next image descriptor */
            pending_has_gce = 0u;
            pending_disposal = 0u;
            pending_user_input = 0u;
            pending_has_trans = 0u;
            pending_trans_idx = 0u;
            pending_delay_cs = 0u;

            g_info.frame_count += 1u;
        } else {
            return GIF_ERR_BAD_BLOCK;
        }
    }

    g_info.parsed = 1u;
    g_info.last_src_ptr = data;
    g_info.last_src_len = len;
    return GIF_OK;
}

/* ---- LZW sub-block bit reader ---- */

typedef struct {
    const BYTE *data;
    DWORD pos;
    DWORD end;
    DWORD block_rem;
    DWORD bit_buf;
    DWORD bit_count;
    BYTE  done;
} GifBitReader;

INTERNAL void gif_br_init(GifBitReader *br, const BYTE *data, DWORD start, DWORD end) {
    br->data = data;
    br->pos = start;
    br->end = end;
    br->block_rem = 0u;
    br->bit_buf = 0u;
    br->bit_count = 0u;
    br->done = 0u;
}

INTERNAL LONG gif_br_read_code(GifBitReader *br, DWORD code_size) {
    DWORD mask = (1u << code_size) - 1u;
    while (br->bit_count < code_size) {
        BYTE next_byte;
        if (br->block_rem == 0u) {
            BYTE sb_len;
            if (br->pos >= br->end) {
                br->done = 1u;
                return GIF_ERR_TRUNCATED;
            }
            sb_len = br->data[br->pos++];
            if (sb_len == 0u) {
                br->done = 1u;
                return GIF_ERR_TRUNCATED;
            }
            if ((DWORD)sb_len > br->end - br->pos) {
                return GIF_ERR_TRUNCATED;
            }
            br->block_rem = (DWORD)sb_len;
        }
        next_byte = br->data[br->pos++];
        br->block_rem -= 1u;
        br->bit_buf |= ((DWORD)next_byte << br->bit_count);
        br->bit_count += 8u;
    }
    {
        DWORD code = br->bit_buf & mask;
        br->bit_buf >>= code_size;
        br->bit_count -= code_size;
        return (LONG)code;
    }
}

/* ---- Variable-width GIF LZW decoder ---- */

WASM_EXPORT LONG gif_decode_lzw_subblocks(
    const BYTE *src,
    DWORD src_len,
    DWORD data_offset,
    DWORD data_end,
    BYTE min_code_size,
    DWORD width,
    DWORD height,
    BYTE interlaced,
    BYTE *out_indices,
    DWORD out_cap
) {
    GifBitReader br;
    DWORD total_pixels;
    DWORD clear_code;
    DWORD eoi_code;
    DWORD next_code;
    DWORD code_size;
    DWORD code_mask_limit;
    DWORD prev_code;
    DWORD pixel_out;
    DWORD i;
    BYTE  first_char = 0u;

    if (src == NULL || out_indices == NULL) {
        return GIF_ERR_INVALID;
    }
    if (min_code_size < 2u || min_code_size > 8u) {
        return GIF_ERR_BAD_LZW;
    }
    if (width == 0u || height == 0u) {
        return GIF_ERR_BAD_DIM;
    }
    if (width > 0xFFFFFFFFu / height) {
        return GIF_ERR_OVERFLOW;
    }
    total_pixels = width * height;
    if (out_cap < total_pixels) {
        return GIF_ERR_BUFFER_SMALL;
    }
    if (data_offset > data_end || data_end > src_len) {
        return GIF_ERR_TRUNCATED;
    }

    clear_code = 1u << (DWORD)min_code_size;
    eoi_code = clear_code + 1u;

    /* Initialize base dictionary entries for literals 0..clear_code-1 */
    for (i = 0u; i < clear_code; ++i) {
        g_lzw_prefix[i] = GIF_CODE_NONE;
        g_lzw_suffix[i] = (BYTE)i;
    }

    next_code = clear_code + 2u;
    code_size = (DWORD)min_code_size + 1u;
    code_mask_limit = 1u << code_size;
    prev_code = GIF_CODE_NONE;
    pixel_out = 0u;

    gif_br_init(&br, src, data_offset, data_end);

    while (pixel_out < total_pixels) {
        LONG code_raw = gif_br_read_code(&br, code_size);
        DWORD code;
        DWORD sp = 0u;
        DWORD cur;

        if (code_raw < 0) {
            /* Stop if we already decoded all pixels; otherwise truncated */
            if (pixel_out >= total_pixels) {
                break;
            }
            return code_raw;
        }
        code = (DWORD)code_raw;

        if (code == clear_code) {
            next_code = clear_code + 2u;
            code_size = (DWORD)min_code_size + 1u;
            code_mask_limit = 1u << code_size;
            prev_code = GIF_CODE_NONE;
            continue;
        }
        if (code == eoi_code) {
            break;
        }

        if (prev_code == GIF_CODE_NONE) {
            if (code >= clear_code) {
                return GIF_ERR_BAD_LZW;
            }
            first_char = g_lzw_suffix[code];
            g_lzw_stack[sp++] = first_char;
            prev_code = code;
        } else {
            if (code < next_code) {
                cur = code;
            } else if (code == next_code) {
                /* KwKwK special case */
                g_lzw_stack[sp++] = first_char;
                cur = prev_code;
            } else {
                return GIF_ERR_BAD_LZW;
            }

            while (cur != GIF_CODE_NONE) {
                if (cur >= GIF_LZW_MAX_CODES || sp >= GIF_LZW_MAX_CODES) {
                    return GIF_ERR_BAD_LZW;
                }
                g_lzw_stack[sp++] = g_lzw_suffix[cur];
                if (g_lzw_prefix[cur] == GIF_CODE_NONE) {
                    first_char = g_lzw_suffix[cur];
                    break;
                }
                cur = g_lzw_prefix[cur];
            }

            if (next_code < GIF_LZW_MAX_CODES) {
                g_lzw_prefix[next_code] = (WORD)prev_code;
                g_lzw_suffix[next_code] = first_char;
                next_code += 1u;
                if (next_code == code_mask_limit && code_size < GIF_LZW_MAX_BITS) {
                    code_size += 1u;
                    code_mask_limit = 1u << code_size;
                }
            }
            prev_code = code;
        }

        while (sp > 0u && pixel_out < total_pixels) {
            BYTE px = g_lzw_stack[--sp];
            if (interlaced) {
                DWORD logical_y = pixel_out / width;
                DWORD x = pixel_out % width;
                DWORD phys_y = gif_interlace_row(logical_y, height);
                out_indices[phys_y * width + x] = px;
            } else {
                out_indices[pixel_out] = px;
            }
            pixel_out += 1u;
        }
    }

    return (LONG)pixel_out;
}

/* ---- Indexed-to-RGBA32 conversion helper ---- */

WASM_EXPORT LONG gif_indexed_to_rgba32(
    const BYTE *indices,
    DWORD pixel_count,
    const BYTE *palette_rgb,
    DWORD palette_entries,
    BYTE has_transparent,
    BYTE transparent_index,
    BYTE *out_rgba,
    DWORD out_cap_bytes
) {
    DWORD i;
    DWORD needed;

    if (indices == NULL || out_rgba == NULL) {
        return GIF_ERR_INVALID;
    }
    if (pixel_count > 0xFFFFFFFFu / 4u) {
        return GIF_ERR_OVERFLOW;
    }
    needed = pixel_count * 4u;
    if (out_cap_bytes < needed) {
        return GIF_ERR_BUFFER_SMALL;
    }

    for (i = 0u; i < pixel_count; ++i) {
        BYTE idx = indices[i];
        DWORD o = i * 4u;
        if (has_transparent && idx == transparent_index) {
            out_rgba[o + 0u] = 0u;
            out_rgba[o + 1u] = 0u;
            out_rgba[o + 2u] = 0u;
            out_rgba[o + 3u] = 0u;
        } else if (palette_rgb != NULL && (DWORD)idx < palette_entries) {
            DWORD p = (DWORD)idx * 3u;
            out_rgba[o + 0u] = palette_rgb[p + 0u];
            out_rgba[o + 1u] = palette_rgb[p + 1u];
            out_rgba[o + 2u] = palette_rgb[p + 2u];
            out_rgba[o + 3u] = 255u;
        } else {
            out_rgba[o + 0u] = 0u;
            out_rgba[o + 1u] = 0u;
            out_rgba[o + 2u] = 0u;
            out_rgba[o + 3u] = 255u;
        }
    }

    return (LONG)needed;
}

/* ---- High-level frame decode exports ---- */

WASM_EXPORT LONG gif_decode_frame_indexed(
    DWORD frame_index,
    BYTE *out_indices,
    DWORD out_cap
) {
    const GifFrame *f;
    if (!g_info.parsed || g_info.last_src_ptr == NULL) {
        return GIF_ERR_NOT_PARSED;
    }
    if (frame_index >= g_info.frame_count) {
        return GIF_ERR_BAD_INDEX;
    }
    f = &g_frames[frame_index];
    return gif_decode_lzw_subblocks(
        g_info.last_src_ptr,
        g_info.last_src_len,
        f->data_offset,
        f->data_end,
        f->lzw_min_code_size,
        (DWORD)f->width,
        (DWORD)f->height,
        f->interlaced,
        out_indices,
        out_cap
    );
}

WASM_EXPORT LONG gif_decode_frame_to_rgba(
    DWORD frame_index,
    BYTE *out_rgba,
    DWORD out_cap_bytes
) {
    const GifFrame *f;
    const BYTE *palette_ptr = NULL;
    DWORD palette_entries = 0u;
    DWORD pixel_count;
    LONG decoded;

    if (!g_info.parsed || g_info.last_src_ptr == NULL) {
        return GIF_ERR_NOT_PARSED;
    }
    if (frame_index >= g_info.frame_count) {
        return GIF_ERR_BAD_INDEX;
    }
    f = &g_frames[frame_index];
    pixel_count = (DWORD)f->width * (DWORD)f->height;
    if (pixel_count > GIF_SCRATCH_IDX_CAP) {
        return GIF_ERR_BUFFER_SMALL;
    }
    decoded = gif_decode_lzw_subblocks(
        g_info.last_src_ptr,
        g_info.last_src_len,
        f->data_offset,
        f->data_end,
        f->lzw_min_code_size,
        (DWORD)f->width,
        (DWORD)f->height,
        f->interlaced,
        g_scratch_idx,
        GIF_SCRATCH_IDX_CAP
    );
    if (decoded < 0) {
        return decoded;
    }

    if (f->has_lct) {
        palette_ptr = g_info.last_src_ptr + f->lct_offset;
        palette_entries = f->lct_count;
    } else if (g_info.has_gct) {
        palette_ptr = g_gct;
        palette_entries = g_info.gct_count;
    }

    return gif_indexed_to_rgba32(
        g_scratch_idx,
        (DWORD)decoded,
        palette_ptr,
        palette_entries,
        f->has_transparent,
        f->transparent_index,
        out_rgba,
        out_cap_bytes
    );
}

/* ---- Metadata getters ---- */

WASM_EXPORT LONG gif_get_version(void) {
    return g_info.parsed ? (LONG)g_info.version : GIF_ERR_NOT_PARSED;
}

WASM_EXPORT DWORD gif_get_screen_width(void) {
    return g_info.parsed ? (DWORD)g_info.screen_width : 0u;
}

WASM_EXPORT DWORD gif_get_screen_height(void) {
    return g_info.parsed ? (DWORD)g_info.screen_height : 0u;
}

WASM_EXPORT DWORD gif_get_gct_flag(void) {
    return g_info.parsed ? (DWORD)g_info.has_gct : 0u;
}

WASM_EXPORT DWORD gif_get_gct_count(void) {
    return g_info.parsed ? g_info.gct_count : 0u;
}

WASM_EXPORT DWORD gif_get_color_resolution(void) {
    return g_info.parsed ? (DWORD)g_info.color_resolution : 0u;
}

WASM_EXPORT DWORD gif_get_bg_color_index(void) {
    return g_info.parsed ? (DWORD)g_info.bg_color_index : 0u;
}

WASM_EXPORT DWORD gif_get_pixel_aspect_ratio(void) {
    return g_info.parsed ? (DWORD)g_info.pixel_aspect_ratio : 0u;
}

WASM_EXPORT DWORD gif_get_trailer_found(void) {
    return g_info.parsed ? (DWORD)g_info.trailer_found : 0u;
}

WASM_EXPORT DWORD gif_get_has_netscape_loop(void) {
    return g_info.parsed ? (DWORD)g_info.has_netscape_loop : 0u;
}

WASM_EXPORT DWORD gif_get_netscape_loop_count(void) {
    return g_info.parsed ? (DWORD)g_info.netscape_loop_count : 0u;
}

WASM_EXPORT DWORD gif_get_comment_count(void) {
    return g_info.parsed ? g_info.comment_count : 0u;
}

WASM_EXPORT DWORD gif_get_app_ext_count(void) {
    return g_info.parsed ? g_info.app_ext_count : 0u;
}

WASM_EXPORT DWORD gif_get_frame_count(void) {
    return g_info.parsed ? g_info.frame_count : 0u;
}

WASM_EXPORT LONG gif_get_gct_rgb(BYTE index, BYTE *out_rgb3) {
    if (!g_info.parsed || out_rgb3 == NULL) {
        return GIF_ERR_NOT_PARSED;
    }
    if ((DWORD)index >= g_info.gct_count) {
        return GIF_ERR_BAD_INDEX;
    }
    out_rgb3[0] = g_gct[(DWORD)index * 3u + 0u];
    out_rgb3[1] = g_gct[(DWORD)index * 3u + 1u];
    out_rgb3[2] = g_gct[(DWORD)index * 3u + 2u];
    return GIF_OK;
}

WASM_EXPORT LONG gif_get_frame_left(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].left : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_top(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].top : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_width(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].width : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_height(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].height : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_interlaced(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].interlaced : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_has_lct(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].has_lct : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_lct_count(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].lct_count : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_disposal(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].disposal_method : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_delay_cs(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].delay_cs : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_has_transparent(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].has_transparent : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_transparent_index(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].transparent_index : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_lzw_min_code_size(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].lzw_min_code_size : GIF_ERR_BAD_INDEX;
}

WASM_EXPORT LONG gif_get_frame_data_bytes(DWORD idx) {
    return (g_info.parsed && idx < g_info.frame_count) ? (LONG)g_frames[idx].data_bytes : GIF_ERR_BAD_INDEX;
}

/* ---- Scratch buffer accessors for JS callers ---- */

WASM_EXPORT BYTE *gif_get_scratch_in_ptr(void) {
    return g_scratch_in;
}

WASM_EXPORT DWORD gif_get_scratch_in_cap(void) {
    return GIF_SCRATCH_IN_CAP;
}

WASM_EXPORT BYTE *gif_get_scratch_idx_ptr(void) {
    return g_scratch_idx;
}

WASM_EXPORT DWORD gif_get_scratch_idx_cap(void) {
    return GIF_SCRATCH_IDX_CAP;
}

WASM_EXPORT BYTE *gif_get_scratch_rgba_ptr(void) {
    return g_scratch_rgba;
}

WASM_EXPORT DWORD gif_get_scratch_rgba_cap(void) {
    return GIF_SCRATCH_RGBA_CAP;
}
