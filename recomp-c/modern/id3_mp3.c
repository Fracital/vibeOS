/*
 * Modern Windows ID3v1/v1.1/v2.2/v2.3/v2.4 tag parser and
 * MPEG-1/2/2.5 Layer I/II/III (MP3) frame header + Xing/Info/VBRI parser
 * for standalone freestanding wasm32.
 *
 * Backing libraries:
 *   - mfplat.dll (Media Foundation MP3 byte stream / media source parsing)
 *   - mfreadwrite.dll (SourceReader audio metadata and duration extraction)
 *
 * Specifications:
 *   - ID3v1 / ID3v1.1: 128-byte "TAG" trailer, Winamp extended genres (0..191)
 *   - ID3v2.2: 3-char frame IDs, 3-byte BE sizes, 6-byte frame headers
 *   - ID3v2.3: 4-char frame IDs, 4-byte BE sizes, 2-byte flags, ext header
 *   - ID3v2.4: 4-char frame IDs, 4-byte syncsafe sizes, footer, unsync/DLI
 *   - ISO/IEC 11172-3 & 13818-3 (MPEG-1/2/2.5 Layer I/II/III frame headers)
 *   - Xing / Info (LAME) and Fraunhofer VBRI variable-bitrate headers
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
typedef uint64_t QWORD;
typedef int32_t  LONG;

/* ---- Status / error codes ---- */

#define ID3_OK                  0
#define ID3_ERR_INVALID        -1
#define ID3_ERR_BAD_MAGIC      -2
#define ID3_ERR_TRUNCATED      -3
#define ID3_ERR_BAD_VERSION    -4
#define ID3_ERR_NOT_FOUND      -5
#define ID3_ERR_BAD_SYNCSAFE   -6
#define ID3_ERR_BAD_ENCODING   -7
#define ID3_ERR_BUFFER_SMALL   -8
#define ID3_ERR_OVERFLOW       -9
#define ID3_ERR_BAD_SYNC       -10
#define ID3_ERR_BAD_HEADER     -11

/* ---- Format constants ---- */

#define ID3V1_TAG_SIZE          128u
#define ID3V1_GENRE_COUNT       192u
#define ID3V2_HEADER_SIZE       10u
#define ID3V2_FOOTER_SIZE       10u
#define ID3V2_MAX_SYNCSAFE      0x0FFFFFFFu

#define ID3V2_FLAG_UNSYNC       0x80u
#define ID3V2_FLAG_EXT_HEADER   0x40u
#define ID3V2_FLAG_EXPERIMENTAL 0x20u
#define ID3V2_FLAG_FOOTER       0x10u

#define ID3V2_FFLAG_V24_UNSYNC  0x0002u
#define ID3V2_FFLAG_V24_DLI     0x0001u

#define ID3V2_ENC_LATIN1        0u
#define ID3V2_ENC_UTF16_BOM     1u
#define ID3V2_ENC_UTF16_BE      2u
#define ID3V2_ENC_UTF8          3u

#define ID3_SCRATCH_BUF_SIZE    65536u
#define ID3_OUT_BUF_SIZE        16384u
#define ID3_TEXT_MAX            128u

#define MP3_VBR_NONE            0u
#define MP3_VBR_XING            1u
#define MP3_VBR_INFO            2u
#define MP3_VBR_VBRI            3u

#define MP3_XING_FLAG_FRAMES    0x0001u
#define MP3_XING_FLAG_BYTES     0x0002u
#define MP3_XING_FLAG_TOC       0x0004u
#define MP3_XING_FLAG_QUALITY   0x0008u

#define MP3_VER_2_5             0u
#define MP3_VER_2               2u
#define MP3_VER_1               3u

#define MP3_LAYER_III           1u
#define MP3_LAYER_II            2u
#define MP3_LAYER_I             3u

#define MP3_MODE_STEREO         0u
#define MP3_MODE_JOINT_STEREO   1u
#define MP3_MODE_DUAL_CHANNEL   2u
#define MP3_MODE_MONO           3u

/* ---- Data structures ---- */

typedef struct {
    BYTE  major_version;
    BYTE  minor_version;
    BYTE  flags;
    BYTE  has_footer;
    DWORD body_size;
    DWORD total_size;
    DWORD ext_header_size;
    DWORD frames_offset;
    DWORD frames_end;
} Id3v2Header;

typedef struct {
    BYTE  id[5];
    BYTE  reserved[3];
    WORD  flags;
    WORD  reserved2;
    DWORD header_offset;
    DWORD data_offset;
    DWORD data_size;
    DWORD raw_size;
} Id3v2Frame;

typedef struct {
    BYTE  encoding;
    BYTE  picture_type;
    BYTE  reserved[2];
    BYTE  mime[64];
    DWORD desc_offset;
    DWORD desc_len;
    DWORD image_offset;
    DWORD image_size;
} Id3v2Apic;

typedef struct {
    BYTE  major_version;
    BYTE  minor_version;
    BYTE  has_apic;
    BYTE  apic_type;
    DWORD total_tag_size;
    DWORD frame_count;
    DWORD track_number;
    DWORD track_total;
    DWORD apic_offset;
    DWORD apic_size;
    BYTE  apic_mime[64];
    BYTE  title[ID3_TEXT_MAX];
    BYTE  artist[ID3_TEXT_MAX];
    BYTE  album[ID3_TEXT_MAX];
    BYTE  year[32];
    BYTE  genre[64];
} Id3v2Summary;

typedef struct {
    BYTE  is_v1_1;
    BYTE  track;
    BYTE  genre;
    BYTE  reserved;
    BYTE  title[32];
    BYTE  artist[32];
    BYTE  album[32];
    BYTE  year[8];
    BYTE  comment[32];
    BYTE  genre_name[32];
} Id3v1Tag;

typedef struct {
    DWORD offset;
    DWORD raw_header;
    BYTE  version;
    BYTE  layer;
    BYTE  has_crc;
    BYTE  padding;
    BYTE  private_bit;
    BYTE  channel_mode;
    BYTE  mode_ext;
    BYTE  copyright;
    BYTE  original;
    BYTE  emphasis;
    BYTE  bitrate_idx;
    BYTE  sample_rate_idx;
    DWORD bitrate_kbps;
    DWORD sample_rate;
    DWORD samples_per_frame;
    DWORD frame_length;
    DWORD side_info_size;
} Mp3FrameHeader;

typedef struct {
    BYTE  type;
    BYTE  has_frames;
    BYTE  has_bytes;
    BYTE  has_toc;
    DWORD offset;
    DWORD flags;
    DWORD frames;
    DWORD bytes;
    DWORD quality;
    DWORD vbri_version;
    DWORD vbri_delay;
    DWORD vbri_toc_entries;
    DWORD vbri_toc_scale;
    DWORD vbri_toc_entry_size;
    DWORD vbri_frames_per_entry;
    BYTE  has_lame;
    BYTE  lame_version[12];
    BYTE  reserved[3];
    DWORD encoder_delay;
    DWORD encoder_padding;
    BYTE  toc[100];
} Mp3VbrHeader;

typedef struct {
    BYTE           has_id3v2;
    BYTE           id3v2_major;
    BYTE           has_id3v1;
    BYTE           has_vbr;
    DWORD          id3v2_size;
    DWORD          audio_offset;
    DWORD          audio_bytes;
    DWORD          total_frames;
    DWORD          duration_ms;
    DWORD          avg_bitrate_kbps;
    Mp3FrameHeader first_frame;
    Mp3VbrHeader   vbr;
} Mp3StreamInfo;

/* ---- Static buffers (keep wasm32 stack small) ---- */

static BYTE g_scratch[ID3_SCRATCH_BUF_SIZE];
static BYTE g_out[ID3_OUT_BUF_SIZE];

/* ---- Freestanding memory helpers (avoid clang memcpy/memset imports) ---- */

INTERNAL void id3_zero(BYTE *dst, DWORD n) {
    for (DWORD i = 0; i < n; i++) {
        dst[i] = 0u;
    }
}

INTERNAL void id3_copy(BYTE *dst, const BYTE *src, DWORD n) {
    for (DWORD i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

INTERNAL DWORD id3_strlen(const BYTE *s, DWORD max_len) {
    DWORD i = 0;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

INTERNAL DWORD id3_read_be16(const BYTE *p) {
    return ((DWORD)p[0] << 8) | (DWORD)p[1];
}

INTERNAL DWORD id3_read_be24(const BYTE *p) {
    return ((DWORD)p[0] << 16) | ((DWORD)p[1] << 8) | (DWORD)p[2];
}

INTERNAL DWORD id3_read_be32(const BYTE *p) {
    return ((DWORD)p[0] << 24) | ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  | (DWORD)p[3];
}

INTERNAL BYTE id3_is_frame_id_char(BYTE c) {
    return (BYTE)((c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9'));
}

INTERNAL LONG id3_id4_equal(const BYTE *a, const BYTE *b) {
    return (a[0] == b[0] && a[1] == b[1] && a[2] == b[2] && a[3] == b[3]) ? 1 : 0;
}

/* ---- Standard MPEG bitrate and sample rate tables ---- */

static const WORD g_mp3_bitrate_v1_l1[16] = {
    0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448, 0
};
static const WORD g_mp3_bitrate_v1_l2[16] = {
    0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384, 0
};
static const WORD g_mp3_bitrate_v1_l3[16] = {
    0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0
};
static const WORD g_mp3_bitrate_v2_l1[16] = {
    0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256, 0
};
static const WORD g_mp3_bitrate_v2_l23[16] = {
    0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0
};

static const DWORD g_mp3_srate_v1[4]   = { 44100u, 48000u, 32000u, 0u };
static const DWORD g_mp3_srate_v2[4]   = { 22050u, 24000u, 16000u, 0u };
static const DWORD g_mp3_srate_v2_5[4] = { 11025u, 12000u,  8000u, 0u };

/* ---- ID3v1 / Winamp extended genre table (0..191) ---- */

static const char *const g_id3v1_genres[ID3V1_GENRE_COUNT] = {
    "Blues", "Classic Rock", "Country", "Dance", "Disco", "Funk", "Grunge",
    "Hip-Hop", "Jazz", "Metal", "New Age", "Oldies", "Other", "Pop", "R&B",
    "Rap", "Reggae", "Rock", "Techno", "Industrial", "Alternative", "Ska",
    "Death Metal", "Pranks", "Soundtrack", "Euro-Techno", "Ambient",
    "Trip-Hop", "Vocal", "Jazz+Funk", "Fusion", "Trance", "Classical",
    "Instrumental", "Acid", "House", "Game", "Sound Clip", "Gospel", "Noise",
    "AlternRock", "Bass", "Soul", "Punk", "Space", "Meditative",
    "Instrumental Pop", "Instrumental Rock", "Ethnic", "Gothic", "Darkwave",
    "Techno-Industrial", "Electronic", "Pop-Folk", "Eurodance", "Dream",
    "Southern Rock", "Comedy", "Cult", "Gangsta", "Top 40", "Christian Rap",
    "Pop/Funk", "Jungle", "Native American", "Cabaret", "New Wave",
    "Psychedelic", "Rave", "Showtunes", "Trailer", "Lo-Fi", "Tribal",
    "Acid Punk", "Acid Jazz", "Polka", "Retro", "Musical", "Rock & Roll",
    "Hard Rock", "Folk", "Folk-Rock", "National Folk", "Swing", "Fast Fusion",
    "Bebop", "Latin", "Revival", "Celtic", "Bluegrass", "Avantgarde",
    "Gothic Rock", "Progressive Rock", "Psychedelic Rock", "Symphonic Rock",
    "Slow Rock", "Big Band", "Chorus", "Easy Listening", "Acoustic", "Humour",
    "Speech", "Chanson", "Opera", "Chamber Music", "Sonata", "Symphony",
    "Booty Bass", "Primus", "Porn Groove", "Satire", "Slow Jam", "Club",
    "Tango", "Samba", "Folklore", "Ballad", "Power Ballad", "Rhythmic Soul",
    "Freestyle", "Duet", "Punk Rock", "Drum Solo", "A capella", "Euro-House",
    "Dance Hall", "Goa", "Drum & Bass", "Club-House", "Hardcore", "Terror",
    "Indie", "BritPop", "Negerpunk", "Polsk Punk", "Beat",
    "Christian Gangsta Rap", "Heavy Metal", "Black Metal", "Crossover",
    "Contemporary Christian", "Christian Rock", "Merengue", "Salsa",
    "Thrash Metal", "Anime", "JPop", "Synthpop", "Abstract", "Art Rock",
    "Baroque", "Bhangra", "Big Beat", "Breakbeat", "Chillout", "Downtempo",
    "Dub", "EBM", "Eclectic", "Electro", "Electroclash", "Emo",
    "Experimental", "Garage", "Global", "IDM", "Illbient", "Industro-Goth",
    "Jam Band", "Krautrock", "Leftfield", "Lounge", "Math Rock",
    "New Romantic", "Nu-Breakz", "Post-Punk", "Post-Rock", "Psytrance",
    "Shoegaze", "Space Rock", "Trop Rock", "World Music", "Neoclassical",
    "Audiobook", "Audio Theatre", "Neue Deutsche Welle", "Podcast",
    "Indie Rock", "G-Funk", "Dubstep", "Garage Rock", "Psybient"
};

/* ---- v2.2 3-char frame ID to v2.3/v2.4 4-char ID map ---- */

typedef struct {
    char v22[4];
    char v24[5];
} Id3v22Map;

static const Id3v22Map g_v22_map[] = {
    { "TT2", "TIT2" },
    { "TP1", "TPE1" },
    { "TP2", "TPE2" },
    { "TAL", "TALB" },
    { "TYE", "TYER" },
    { "TDA", "TDAT" },
    { "TRK", "TRCK" },
    { "TCO", "TCON" },
    { "TCM", "TCOM" },
    { "TPA", "TPOS" },
    { "TT1", "TIT1" },
    { "TT3", "TIT3" },
    { "TEN", "TENC" },
    { "TCR", "TCOP" },
    { "COM", "COMM" },
    { "PIC", "APIC" },
    { "ULT", "USLT" },
    { "WXX", "WXXX" },
    { "TXX", "TXXX" },
    { "UFI", "UFID" },
    { "CNT", "PCNT" },
    { "POP", "POPM" },
    { "TPB", "TPUB" },
    { "TLE", "TLEN" },
    { "TLA", "TLAN" },
    { "TBP", "TBPM" }
};

INTERNAL void id3_map_v22_id(const BYTE *id3, BYTE *out4) {
    DWORD count = (DWORD)(sizeof(g_v22_map) / sizeof(g_v22_map[0]));
    for (DWORD i = 0; i < count; i++) {
        if (id3[0] == (BYTE)g_v22_map[i].v22[0] &&
            id3[1] == (BYTE)g_v22_map[i].v22[1] &&
            id3[2] == (BYTE)g_v22_map[i].v22[2]) {
            out4[0] = (BYTE)g_v22_map[i].v24[0];
            out4[1] = (BYTE)g_v22_map[i].v24[1];
            out4[2] = (BYTE)g_v22_map[i].v24[2];
            out4[3] = (BYTE)g_v22_map[i].v24[3];
            return;
        }
    }
    out4[0] = id3[0];
    out4[1] = id3[1];
    out4[2] = id3[2];
    out4[3] = 0u;
}

/* ---- Buffer exports for JS host ---- */

WASM_EXPORT BYTE *id3_mp3_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD id3_mp3_get_scratch_size(void) {
    return ID3_SCRATCH_BUF_SIZE;
}

WASM_EXPORT BYTE *id3_mp3_get_out_ptr(void) {
    return g_out;
}

WASM_EXPORT DWORD id3_mp3_get_out_size(void) {
    return ID3_OUT_BUF_SIZE;
}

/* ---- ID3v2 syncsafe 28-bit integer helpers ---- */

WASM_EXPORT LONG id3v2_is_syncsafe(const BYTE *in4) {
    if (!in4) {
        return 0;
    }
    return ((in4[0] | in4[1] | in4[2] | in4[3]) & 0x80u) == 0u ? 1 : 0;
}

WASM_EXPORT LONG id3v2_decode_syncsafe(const BYTE *in4) {
    if (!in4) {
        return ID3_ERR_INVALID;
    }
    if (!id3v2_is_syncsafe(in4)) {
        return ID3_ERR_BAD_SYNCSAFE;
    }
    return (LONG)(((DWORD)in4[0] << 21) |
                  ((DWORD)in4[1] << 14) |
                  ((DWORD)in4[2] << 7)  |
                  ((DWORD)in4[3]));
}

WASM_EXPORT LONG id3v2_encode_syncsafe(DWORD val, BYTE *out4) {
    if (!out4) {
        return ID3_ERR_INVALID;
    }
    if (val > ID3V2_MAX_SYNCSAFE) {
        return ID3_ERR_OVERFLOW;
    }
    out4[0] = (BYTE)((val >> 21) & 0x7Fu);
    out4[1] = (BYTE)((val >> 14) & 0x7Fu);
    out4[2] = (BYTE)((val >> 7)  & 0x7Fu);
    out4[3] = (BYTE)(val & 0x7Fu);
    return ID3_OK;
}

WASM_EXPORT LONG id3v2_unsync_decode(const BYTE *src, DWORD src_len,
                                     BYTE *dst, DWORD dst_cap) {
    if (!src || !dst) {
        return ID3_ERR_INVALID;
    }
    DWORD out_len = 0u;
    for (DWORD i = 0u; i < src_len; i++) {
        if (out_len >= dst_cap) {
            return ID3_ERR_BUFFER_SMALL;
        }
        BYTE b = src[i];
        dst[out_len++] = b;
        if (b == 0xFFu && (i + 1u) < src_len && src[i + 1u] == 0x00u) {
            i++;
        }
    }
    return (LONG)out_len;
}

/* ---- UTF-8 codepoint writer ---- */

INTERNAL LONG id3_put_utf8(DWORD cp, BYTE *dst, DWORD dst_cap, DWORD *pos) {
    DWORD p = *pos;
    if (cp <= 0x7Fu) {
        if (p + 1u > dst_cap) return ID3_ERR_BUFFER_SMALL;
        dst[p++] = (BYTE)cp;
    } else if (cp <= 0x7FFu) {
        if (p + 2u > dst_cap) return ID3_ERR_BUFFER_SMALL;
        dst[p++] = (BYTE)(0xC0u | (cp >> 6));
        dst[p++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else if (cp <= 0xFFFFu) {
        if (p + 3u > dst_cap) return ID3_ERR_BUFFER_SMALL;
        dst[p++] = (BYTE)(0xE0u | (cp >> 12));
        dst[p++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        dst[p++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else if (cp <= 0x10FFFFu) {
        if (p + 4u > dst_cap) return ID3_ERR_BUFFER_SMALL;
        dst[p++] = (BYTE)(0xF0u | (cp >> 18));
        dst[p++] = (BYTE)(0x80u | ((cp >> 12) & 0x3Fu));
        dst[p++] = (BYTE)(0x80u | ((cp >> 6) & 0x3Fu));
        dst[p++] = (BYTE)(0x80u | (cp & 0x3Fu));
    } else {
        return id3_put_utf8(0xFFFDu, dst, dst_cap, pos);
    }
    *pos = p;
    return ID3_OK;
}

/* ---- Text frame decoder (ISO-8859-1, UTF-16 BOM, UTF-16BE, UTF-8) ---- */

WASM_EXPORT LONG id3v2_decode_text(BYTE encoding, const BYTE *src, DWORD src_len,
                                   BYTE *dst, DWORD dst_cap) {
    if (!dst || dst_cap == 0u) {
        return ID3_ERR_INVALID;
    }
    if (!src || src_len == 0u) {
        dst[0] = 0u;
        return 0;
    }

    DWORD out_pos = 0u;
    DWORD cap = dst_cap - 1u; /* reserve NUL terminator */

    if (encoding == ID3V2_ENC_LATIN1) {
        for (DWORD i = 0u; i < src_len; i++) {
            BYTE c = src[i];
            if (c == 0u) {
                break;
            }
            LONG rc = id3_put_utf8((DWORD)c, dst, cap, &out_pos);
            if (rc != ID3_OK) {
                break;
            }
        }
        dst[out_pos] = 0u;
        return (LONG)out_pos;
    }

    if (encoding == ID3V2_ENC_UTF16_BOM || encoding == ID3V2_ENC_UTF16_BE) {
        DWORD i = 0u;
        BYTE big_endian = (encoding == ID3V2_ENC_UTF16_BE) ? 1u : 0u;
        if (encoding == ID3V2_ENC_UTF16_BOM) {
            if (src_len >= 2u) {
                if (src[0] == 0xFEu && src[1] == 0xFFu) {
                    big_endian = 1u;
                    i = 2u;
                } else if (src[0] == 0xFFu && src[1] == 0xFEu) {
                    big_endian = 0u;
                    i = 2u;
                }
            }
        }
        while (i + 1u < src_len) {
            DWORD u1 = big_endian
                ? (((DWORD)src[i] << 8) | (DWORD)src[i + 1u])
                : (((DWORD)src[i + 1u] << 8) | (DWORD)src[i]);
            i += 2u;
            if (u1 == 0u) {
                break;
            }
            DWORD cp = u1;
            if (u1 >= 0xD800u && u1 <= 0xDBFFu && (i + 1u) < src_len) {
                DWORD u2 = big_endian
                    ? (((DWORD)src[i] << 8) | (DWORD)src[i + 1u])
                    : (((DWORD)src[i + 1u] << 8) | (DWORD)src[i]);
                if (u2 >= 0xDC00u && u2 <= 0xDFFFu) {
                    i += 2u;
                    cp = 0x10000u + (((u1 - 0xD800u) << 10) | (u2 - 0xDC00u));
                } else {
                    cp = 0xFFFDu;
                }
            } else if (u1 >= 0xDC00u && u1 <= 0xDFFFu) {
                cp = 0xFFFDu;
            }
            LONG rc = id3_put_utf8(cp, dst, cap, &out_pos);
            if (rc != ID3_OK) {
                break;
            }
        }
        dst[out_pos] = 0u;
        return (LONG)out_pos;
    }

    if (encoding == ID3V2_ENC_UTF8) {
        DWORD n = src_len;
        for (DWORD i = 0u; i < n; i++) {
            if (src[i] == 0u) {
                n = i;
                break;
            }
        }
        if (n > cap) {
            n = cap;
        }
        id3_copy(dst, src, n);
        dst[n] = 0u;
        return (LONG)n;
    }

    dst[0] = 0u;
    return ID3_ERR_BAD_ENCODING;
}

/* ---- ID3v2 header parser ---- */

WASM_EXPORT LONG id3v2_has_header(const BYTE *buf, DWORD len) {
    if (!buf || len < ID3V2_HEADER_SIZE) {
        return 0;
    }
    if (buf[0] != 'I' || buf[1] != 'D' || buf[2] != '3') {
        return 0;
    }
    if (buf[3] < 2u || buf[3] > 4u || buf[4] == 0xFFu) {
        return 0;
    }
    return id3v2_is_syncsafe(buf + 6);
}

WASM_EXPORT LONG id3v2_parse_header(const BYTE *buf, DWORD len, Id3v2Header *out) {
    if (!buf || !out) {
        return ID3_ERR_INVALID;
    }
    id3_zero((BYTE *)out, (DWORD)sizeof(*out));

    if (len < ID3V2_HEADER_SIZE) {
        return ID3_ERR_TRUNCATED;
    }
    if (buf[0] != 'I' || buf[1] != 'D' || buf[2] != '3') {
        return ID3_ERR_BAD_MAGIC;
    }
    BYTE major = buf[3];
    BYTE minor = buf[4];
    if (major < 2u || major > 4u || minor == 0xFFu) {
        return ID3_ERR_BAD_VERSION;
    }

    LONG body = id3v2_decode_syncsafe(buf + 6);
    if (body < 0) {
        return body;
    }
    DWORD body_size = (DWORD)body;
    BYTE flags = buf[5];
    BYTE has_footer = (major == 4u && (flags & ID3V2_FLAG_FOOTER) != 0u) ? 1u : 0u;
    DWORD total = ID3V2_HEADER_SIZE + body_size + (has_footer ? ID3V2_FOOTER_SIZE : 0u);

    DWORD frames_off = ID3V2_HEADER_SIZE;
    DWORD frames_end = ID3V2_HEADER_SIZE + body_size;
    DWORD ext_size = 0u;

    if ((flags & ID3V2_FLAG_EXT_HEADER) != 0u && major >= 3u) {
        DWORD avail = (len < frames_end) ? len : frames_end;
        if (frames_off + 4u > avail) {
            return ID3_ERR_TRUNCATED;
        }
        if (major == 3u) {
            /* ID3v2.3: 4-byte BE size excluding itself */
            DWORD sz = id3_read_be32(buf + frames_off);
            if (sz > body_size || frames_off + 4u + sz > frames_end) {
                return ID3_ERR_TRUNCATED;
            }
            ext_size = 4u + sz;
            frames_off += ext_size;
        } else {
            /* ID3v2.4: 4-byte syncsafe size including itself (min 6) */
            LONG sz_s = id3v2_decode_syncsafe(buf + frames_off);
            if (sz_s < 6) {
                return ID3_ERR_BAD_SYNCSAFE;
            }
            DWORD sz = (DWORD)sz_s;
            if (sz > body_size || frames_off + sz > frames_end) {
                return ID3_ERR_TRUNCATED;
            }
            ext_size = sz;
            frames_off += ext_size;
        }
    }

    out->major_version   = major;
    out->minor_version   = minor;
    out->flags           = flags;
    out->has_footer      = has_footer;
    out->body_size       = body_size;
    out->total_size      = total;
    out->ext_header_size = ext_size;
    out->frames_offset   = frames_off;
    out->frames_end      = frames_end;
    return ID3_OK;
}

WASM_EXPORT LONG id3v2_get_tag_total_size(const BYTE *buf, DWORD len) {
    Id3v2Header hdr;
    LONG rc = id3v2_parse_header(buf, len, &hdr);
    if (rc != ID3_OK) {
        return rc;
    }
    return (LONG)hdr.total_size;
}

/* ---- ID3v2 frame parser and walker ---- */

INTERNAL LONG id3v2_parse_one_frame(const BYTE *buf, DWORD end, BYTE major,
                                    DWORD pos, Id3v2Frame *out, DWORD *next_pos) {
    if (pos >= end) {
        return ID3_ERR_NOT_FOUND;
    }
    if (buf[pos] == 0u) {
        /* Padding reached */
        return ID3_ERR_NOT_FOUND;
    }

    if (major == 2u) {
        if (pos + 6u > end) {
            return ID3_ERR_TRUNCATED;
        }
        if (!id3_is_frame_id_char(buf[pos]) ||
            !id3_is_frame_id_char(buf[pos + 1u]) ||
            !id3_is_frame_id_char(buf[pos + 2u])) {
            return ID3_ERR_NOT_FOUND;
        }
        DWORD fsize = id3_read_be24(buf + pos + 3u);
        if (pos + 6u + fsize > end) {
            return ID3_ERR_TRUNCATED;
        }
        id3_zero((BYTE *)out, (DWORD)sizeof(*out));
        id3_map_v22_id(buf + pos, out->id);
        out->id[4]         = 0u;
        out->flags         = 0u;
        out->header_offset = pos;
        out->data_offset   = pos + 6u;
        out->data_size     = fsize;
        out->raw_size      = fsize;
        *next_pos = pos + 6u + fsize;
        return ID3_OK;
    }

    /* ID3v2.3 or ID3v2.4 */
    if (pos + 10u > end) {
        return ID3_ERR_TRUNCATED;
    }
    if (!id3_is_frame_id_char(buf[pos]) ||
        !id3_is_frame_id_char(buf[pos + 1u]) ||
        !id3_is_frame_id_char(buf[pos + 2u]) ||
        !id3_is_frame_id_char(buf[pos + 3u])) {
        return ID3_ERR_NOT_FOUND;
    }

    DWORD fsize = 0u;
    if (major == 4u) {
        LONG sz = id3v2_decode_syncsafe(buf + pos + 4u);
        if (sz < 0) {
            return sz;
        }
        fsize = (DWORD)sz;
    } else {
        fsize = id3_read_be32(buf + pos + 4u);
    }

    WORD flags = (WORD)id3_read_be16(buf + pos + 8u);
    if (pos + 10u + fsize > end) {
        return ID3_ERR_TRUNCATED;
    }

    DWORD data_off = pos + 10u;
    DWORD data_sz  = fsize;
    if (major == 4u && (flags & ID3V2_FFLAG_V24_DLI) != 0u) {
        if (data_sz < 4u) {
            return ID3_ERR_TRUNCATED;
        }
        data_off += 4u;
        data_sz  -= 4u;
    }

    id3_zero((BYTE *)out, (DWORD)sizeof(*out));
    out->id[0]         = buf[pos];
    out->id[1]         = buf[pos + 1u];
    out->id[2]         = buf[pos + 2u];
    out->id[3]         = buf[pos + 3u];
    out->id[4]         = 0u;
    out->flags         = flags;
    out->header_offset = pos;
    out->data_offset   = data_off;
    out->data_size     = data_sz;
    out->raw_size      = fsize;
    *next_pos = pos + 10u + fsize;
    return ID3_OK;
}

WASM_EXPORT LONG id3v2_walk_frames(const BYTE *buf, DWORD len,
                                   Id3v2Frame *out_frames, DWORD max_frames) {
    Id3v2Header hdr;
    LONG rc = id3v2_parse_header(buf, len, &hdr);
    if (rc != ID3_OK) {
        return rc;
    }
    DWORD end = (len < hdr.frames_end) ? len : hdr.frames_end;
    DWORD pos = hdr.frames_offset;
    DWORD count = 0u;

    while (pos < end) {
        Id3v2Frame fr;
        DWORD next = pos;
        LONG frc = id3v2_parse_one_frame(buf, end, hdr.major_version, pos, &fr, &next);
        if (frc != ID3_OK) {
            break;
        }
        if (out_frames && count < max_frames) {
            out_frames[count] = fr;
        }
        count++;
        if (next <= pos) {
            break;
        }
        pos = next;
    }
    return (LONG)count;
}

WASM_EXPORT LONG id3v2_find_frame(const BYTE *buf, DWORD len,
                                  const BYTE *id4, Id3v2Frame *out) {
    if (!buf || !id4 || !out) {
        return ID3_ERR_INVALID;
    }
    Id3v2Header hdr;
    LONG rc = id3v2_parse_header(buf, len, &hdr);
    if (rc != ID3_OK) {
        return rc;
    }
    DWORD end = (len < hdr.frames_end) ? len : hdr.frames_end;
    DWORD pos = hdr.frames_offset;

    while (pos < end) {
        Id3v2Frame fr;
        DWORD next = pos;
        LONG frc = id3v2_parse_one_frame(buf, end, hdr.major_version, pos, &fr, &next);
        if (frc != ID3_OK) {
            break;
        }
        if (id3_id4_equal(fr.id, id4)) {
            *out = fr;
            return ID3_OK;
        }
        if (next <= pos) {
            break;
        }
        pos = next;
    }
    return ID3_ERR_NOT_FOUND;
}

WASM_EXPORT LONG id3v2_read_text_frame(const BYTE *buf, DWORD len,
                                       const BYTE *id4, BYTE *dst, DWORD dst_cap) {
    if (!buf || !id4 || !dst || dst_cap == 0u) {
        return ID3_ERR_INVALID;
    }
    Id3v2Frame fr;
    LONG rc = id3v2_find_frame(buf, len, id4, &fr);
    if (rc != ID3_OK) {
        return rc;
    }
    if (fr.data_size == 0u) {
        dst[0] = 0u;
        return 0;
    }
    BYTE enc = buf[fr.data_offset];
    return id3v2_decode_text(enc, buf + fr.data_offset + 1u, fr.data_size - 1u, dst, dst_cap);
}

/* ---- APIC / PIC parser ---- */

WASM_EXPORT LONG id3v2_parse_apic(const BYTE *payload, DWORD payload_len,
                                  BYTE major_ver, Id3v2Apic *out) {
    if (!payload || !out) {
        return ID3_ERR_INVALID;
    }
    id3_zero((BYTE *)out, (DWORD)sizeof(*out));
    if (payload_len < 4u) {
        return ID3_ERR_TRUNCATED;
    }

    BYTE enc = payload[0];
    DWORD pos = 1u;
    out->encoding = enc;

    if (major_ver == 2u) {
        /* PIC: enc(1), format(3), pic_type(1), desc(terminated), image data */
        if (pos + 4u > payload_len) {
            return ID3_ERR_TRUNCATED;
        }
        out->mime[0] = 'i'; out->mime[1] = 'm'; out->mime[2] = 'a';
        out->mime[3] = 'g'; out->mime[4] = 'e'; out->mime[5] = '/';
        out->mime[6] = payload[pos];
        out->mime[7] = payload[pos + 1u];
        out->mime[8] = payload[pos + 2u];
        out->mime[9] = 0u;
        pos += 3u;
    } else {
        /* APIC: enc(1), mime(NUL-term latin1), pic_type(1), desc(terminated), image data */
        DWORD mlen = 0u;
        while (pos < payload_len && payload[pos] != 0u) {
            if (mlen + 1u < sizeof(out->mime)) {
                out->mime[mlen++] = payload[pos];
            }
            pos++;
        }
        if (pos >= payload_len) {
            return ID3_ERR_TRUNCATED;
        }
        out->mime[mlen] = 0u;
        pos++; /* skip NUL */
    }

    if (pos >= payload_len) {
        return ID3_ERR_TRUNCATED;
    }
    out->picture_type = payload[pos++];
    out->desc_offset = pos;

    DWORD desc_end = pos;
    if (enc == ID3V2_ENC_UTF16_BOM || enc == ID3V2_ENC_UTF16_BE) {
        while (pos + 1u < payload_len) {
            if (payload[pos] == 0u && payload[pos + 1u] == 0u) {
                desc_end = pos;
                pos += 2u;
                break;
            }
            pos += 2u;
            desc_end = pos;
        }
    } else {
        while (pos < payload_len && payload[pos] != 0u) {
            pos++;
        }
        desc_end = pos;
        if (pos < payload_len) {
            pos++;
        }
    }

    if (pos > payload_len) {
        pos = payload_len;
    }
    out->desc_len     = desc_end - out->desc_offset;
    out->image_offset = pos;
    out->image_size   = payload_len - pos;
    return ID3_OK;
}

/* ---- Genre and track helpers ---- */

WASM_EXPORT LONG id3v1_genre_name(BYTE genre, BYTE *dst, DWORD dst_cap) {
    if (!dst || dst_cap == 0u) {
        return ID3_ERR_INVALID;
    }
    const char *name = (genre < ID3V1_GENRE_COUNT) ? g_id3v1_genres[genre] : "Unknown";
    DWORD n = 0u;
    while (name[n] != '\0' && n + 1u < dst_cap) {
        dst[n] = (BYTE)name[n];
        n++;
    }
    dst[n] = 0u;
    return (LONG)n;
}

INTERNAL void id3_parse_track_string(const BYTE *s, DWORD *track, DWORD *total) {
    DWORD t = 0u;
    DWORD tot = 0u;
    DWORD i = 0u;
    while (s[i] >= '0' && s[i] <= '9') {
        t = t * 10u + (DWORD)(s[i] - '0');
        i++;
    }
    if (s[i] == '/') {
        i++;
        while (s[i] >= '0' && s[i] <= '9') {
            tot = tot * 10u + (DWORD)(s[i] - '0');
            i++;
        }
    }
    *track = t;
    *total = tot;
}

INTERNAL void id3_resolve_tcon(const BYTE *raw, BYTE *dst, DWORD dst_cap) {
    if (dst_cap == 0u) return;
    DWORD idx = 0u;
    DWORD i = 0u;
    if (raw[0] == '(' && raw[1] >= '0' && raw[1] <= '9') {
        i = 1u;
        while (raw[i] >= '0' && raw[i] <= '9') {
            idx = idx * 10u + (DWORD)(raw[i] - '0');
            i++;
        }
        if (raw[i] == ')') {
            if (raw[i + 1u] != 0u && raw[i + 1u] != '(') {
                DWORD n = id3_strlen(raw + i + 1u, dst_cap - 1u);
                id3_copy(dst, raw + i + 1u, n);
                dst[n] = 0u;
                return;
            }
            if (idx < ID3V1_GENRE_COUNT) {
                (void)id3v1_genre_name((BYTE)idx, dst, dst_cap);
                return;
            }
        }
    } else if (raw[0] >= '0' && raw[0] <= '9') {
        BYTE all_digits = 1u;
        while (raw[i] != 0u) {
            if (raw[i] < '0' || raw[i] > '9') {
                all_digits = 0u;
                break;
            }
            idx = idx * 10u + (DWORD)(raw[i] - '0');
            i++;
        }
        if (all_digits && idx < ID3V1_GENRE_COUNT) {
            (void)id3v1_genre_name((BYTE)idx, dst, dst_cap);
            return;
        }
    }
    DWORD n = id3_strlen(raw, dst_cap - 1u);
    id3_copy(dst, raw, n);
    dst[n] = 0u;
}

/* ---- ID3v2 summary extractor ---- */

WASM_EXPORT LONG id3v2_parse_summary(const BYTE *buf, DWORD len, Id3v2Summary *out) {
    if (!buf || !out) {
        return ID3_ERR_INVALID;
    }
    id3_zero((BYTE *)out, (DWORD)sizeof(*out));

    Id3v2Header hdr;
    LONG rc = id3v2_parse_header(buf, len, &hdr);
    if (rc != ID3_OK) {
        return rc;
    }
    out->major_version  = hdr.major_version;
    out->minor_version  = hdr.minor_version;
    out->total_tag_size = hdr.total_size;

    DWORD end = (len < hdr.frames_end) ? len : hdr.frames_end;
    DWORD pos = hdr.frames_offset;
    BYTE tmp[ID3_TEXT_MAX];

    while (pos < end) {
        Id3v2Frame fr;
        DWORD next = pos;
        LONG frc = id3v2_parse_one_frame(buf, end, hdr.major_version, pos, &fr, &next);
        if (frc != ID3_OK) {
            break;
        }
        out->frame_count++;

        if (fr.data_size > 0u) {
            BYTE enc = buf[fr.data_offset];
            const BYTE *p = buf + fr.data_offset + 1u;
            DWORD plen = fr.data_size - 1u;

            if (id3_id4_equal(fr.id, (const BYTE *)"TIT2")) {
                (void)id3v2_decode_text(enc, p, plen, out->title, sizeof(out->title));
            } else if (id3_id4_equal(fr.id, (const BYTE *)"TPE1")) {
                (void)id3v2_decode_text(enc, p, plen, out->artist, sizeof(out->artist));
            } else if (id3_id4_equal(fr.id, (const BYTE *)"TALB")) {
                (void)id3v2_decode_text(enc, p, plen, out->album, sizeof(out->album));
            } else if (id3_id4_equal(fr.id, (const BYTE *)"TDRC")) {
                (void)id3v2_decode_text(enc, p, plen, out->year, sizeof(out->year));
            } else if (id3_id4_equal(fr.id, (const BYTE *)"TYER") && out->year[0] == 0u) {
                (void)id3v2_decode_text(enc, p, plen, out->year, sizeof(out->year));
            } else if (id3_id4_equal(fr.id, (const BYTE *)"TRCK")) {
                if (id3v2_decode_text(enc, p, plen, tmp, sizeof(tmp)) >= 0) {
                    id3_parse_track_string(tmp, &out->track_number, &out->track_total);
                }
            } else if (id3_id4_equal(fr.id, (const BYTE *)"TCON")) {
                if (id3v2_decode_text(enc, p, plen, tmp, sizeof(tmp)) >= 0) {
                    id3_resolve_tcon(tmp, out->genre, sizeof(out->genre));
                }
            } else if (id3_id4_equal(fr.id, (const BYTE *)"APIC") && !out->has_apic) {
                Id3v2Apic apic;
                if (id3v2_parse_apic(buf + fr.data_offset, fr.data_size,
                                     hdr.major_version, &apic) == ID3_OK) {
                    out->has_apic    = 1u;
                    out->apic_type   = apic.picture_type;
                    out->apic_offset = fr.data_offset + apic.image_offset;
                    out->apic_size   = apic.image_size;
                    id3_copy(out->apic_mime, apic.mime, sizeof(out->apic_mime));
                }
            }
        }

        if (next <= pos) {
            break;
        }
        pos = next;
    }
    return ID3_OK;
}

/* ---- ID3v1 / ID3v1.1 128-byte trailer parser ---- */

INTERNAL void id3v1_copy_trimmed(BYTE *dst, const BYTE *src, DWORD n) {
    DWORD end = n;
    while (end > 0u && (src[end - 1u] == 0u || src[end - 1u] == ' ')) {
        end--;
    }
    id3_copy(dst, src, end);
    dst[end] = 0u;
}

WASM_EXPORT LONG id3v1_has_tag(const BYTE *buf, DWORD len) {
    if (!buf || len < ID3V1_TAG_SIZE) {
        return 0;
    }
    const BYTE *t = buf + (len - ID3V1_TAG_SIZE);
    return (t[0] == 'T' && t[1] == 'A' && t[2] == 'G') ? 1 : 0;
}

WASM_EXPORT LONG id3v1_parse(const BYTE *buf, DWORD len, Id3v1Tag *out) {
    if (!buf || !out) {
        return ID3_ERR_INVALID;
    }
    id3_zero((BYTE *)out, (DWORD)sizeof(*out));
    if (len < ID3V1_TAG_SIZE) {
        return ID3_ERR_TRUNCATED;
    }
    const BYTE *t = buf + (len - ID3V1_TAG_SIZE);
    if (t[0] != 'T' || t[1] != 'A' || t[2] != 'G') {
        return ID3_ERR_BAD_MAGIC;
    }

    id3v1_copy_trimmed(out->title,  t + 3,  30u);
    id3v1_copy_trimmed(out->artist, t + 33, 30u);
    id3v1_copy_trimmed(out->album,  t + 63, 30u);
    id3v1_copy_trimmed(out->year,   t + 93, 4u);

    if (t[125] == 0u && t[126] != 0u) {
        out->is_v1_1 = 1u;
        out->track   = t[126];
        id3v1_copy_trimmed(out->comment, t + 97, 28u);
    } else {
        out->is_v1_1 = 0u;
        out->track   = 0u;
        id3v1_copy_trimmed(out->comment, t + 97, 30u);
    }

    out->genre = t[127];
    (void)id3v1_genre_name(out->genre, out->genre_name, sizeof(out->genre_name));
    return ID3_OK;
}

/* ---- MPEG-1/2/2.5 Layer I/II/III frame header parser ---- */

WASM_EXPORT LONG mp3_parse_frame_header(DWORD raw_be, Mp3FrameHeader *out) {
    if (!out) {
        return ID3_ERR_INVALID;
    }
    id3_zero((BYTE *)out, (DWORD)sizeof(*out));

    /* 11-bit sync word 0xFFE (bits 31..21 all 1s) */
    if ((raw_be & 0xFFE00000u) != 0xFFE00000u) {
        return ID3_ERR_BAD_SYNC;
    }

    BYTE ver_bits   = (BYTE)((raw_be >> 19) & 0x03u);
    BYTE layer_bits = (BYTE)((raw_be >> 17) & 0x03u);
    BYTE prot_bit   = (BYTE)((raw_be >> 16) & 0x01u);
    BYTE br_idx     = (BYTE)((raw_be >> 12) & 0x0Fu);
    BYTE sr_idx     = (BYTE)((raw_be >> 10) & 0x03u);
    BYTE padding    = (BYTE)((raw_be >> 9)  & 0x01u);
    BYTE priv_bit   = (BYTE)((raw_be >> 8)  & 0x01u);
    BYTE ch_mode    = (BYTE)((raw_be >> 6)  & 0x03u);
    BYTE mode_ext   = (BYTE)((raw_be >> 4)  & 0x03u);
    BYTE copyright  = (BYTE)((raw_be >> 3)  & 0x01u);
    BYTE original   = (BYTE)((raw_be >> 2)  & 0x01u);
    BYTE emphasis   = (BYTE)(raw_be & 0x03u);

    if (ver_bits == 1u || layer_bits == 0u || br_idx == 0u || br_idx == 15u ||
        sr_idx == 3u || emphasis == 2u) {
        return ID3_ERR_BAD_HEADER;
    }

    DWORD bitrate_kbps = 0u;
    if (ver_bits == MP3_VER_1) {
        if (layer_bits == MP3_LAYER_I)       bitrate_kbps = g_mp3_bitrate_v1_l1[br_idx];
        else if (layer_bits == MP3_LAYER_II) bitrate_kbps = g_mp3_bitrate_v1_l2[br_idx];
        else                                 bitrate_kbps = g_mp3_bitrate_v1_l3[br_idx];
    } else {
        if (layer_bits == MP3_LAYER_I)       bitrate_kbps = g_mp3_bitrate_v2_l1[br_idx];
        else                                 bitrate_kbps = g_mp3_bitrate_v2_l23[br_idx];
    }

    DWORD sample_rate = 0u;
    if (ver_bits == MP3_VER_1)      sample_rate = g_mp3_srate_v1[sr_idx];
    else if (ver_bits == MP3_VER_2) sample_rate = g_mp3_srate_v2[sr_idx];
    else                            sample_rate = g_mp3_srate_v2_5[sr_idx];

    if (bitrate_kbps == 0u || sample_rate == 0u) {
        return ID3_ERR_BAD_HEADER;
    }

    DWORD samples_per_frame = 1152u;
    DWORD frame_length = 0u;
    if (layer_bits == MP3_LAYER_I) {
        samples_per_frame = 384u;
        frame_length = ((12u * bitrate_kbps * 1000u) / sample_rate + (DWORD)padding) * 4u;
    } else if (layer_bits == MP3_LAYER_II) {
        samples_per_frame = 1152u;
        frame_length = (144u * bitrate_kbps * 1000u) / sample_rate + (DWORD)padding;
    } else {
        if (ver_bits == MP3_VER_1) {
            samples_per_frame = 1152u;
            frame_length = (144u * bitrate_kbps * 1000u) / sample_rate + (DWORD)padding;
        } else {
            samples_per_frame = 576u;
            frame_length = (72u * bitrate_kbps * 1000u) / sample_rate + (DWORD)padding;
        }
    }

    DWORD side_info = 0u;
    if (layer_bits == MP3_LAYER_III) {
        if (ver_bits == MP3_VER_1) {
            side_info = (ch_mode == MP3_MODE_MONO) ? 17u : 32u;
        } else {
            side_info = (ch_mode == MP3_MODE_MONO) ? 9u : 17u;
        }
    }

    out->raw_header        = raw_be;
    out->version           = ver_bits;
    out->layer             = layer_bits;
    out->has_crc           = (prot_bit == 0u) ? 1u : 0u;
    out->padding           = padding;
    out->private_bit       = priv_bit;
    out->channel_mode      = ch_mode;
    out->mode_ext          = mode_ext;
    out->copyright         = copyright;
    out->original          = original;
    out->emphasis          = emphasis;
    out->bitrate_idx       = br_idx;
    out->sample_rate_idx   = sr_idx;
    out->bitrate_kbps      = bitrate_kbps;
    out->sample_rate       = sample_rate;
    out->samples_per_frame = samples_per_frame;
    out->frame_length      = frame_length;
    out->side_info_size    = side_info;
    return ID3_OK;
}

WASM_EXPORT LONG mp3_parse_frame_header_bytes(const BYTE *buf, DWORD len,
                                              Mp3FrameHeader *out) {
    if (!buf || !out) {
        return ID3_ERR_INVALID;
    }
    if (len < 4u) {
        return ID3_ERR_TRUNCATED;
    }
    return mp3_parse_frame_header(id3_read_be32(buf), out);
}

WASM_EXPORT LONG mp3_find_first_frame(const BYTE *buf, DWORD len,
                                      DWORD start_offset, Mp3FrameHeader *out) {
    if (!buf || !out) {
        return ID3_ERR_INVALID;
    }
    DWORD pos = start_offset;
    if (pos == 0u && id3v2_has_header(buf, len)) {
        LONG tsz = id3v2_get_tag_total_size(buf, len);
        if (tsz > 0 && (DWORD)tsz < len) {
            pos = (DWORD)tsz;
        }
    }

    DWORD end = len;
    if (end >= ID3V1_TAG_SIZE && id3v1_has_tag(buf, end)) {
        end -= ID3V1_TAG_SIZE;
    }

    DWORD fallback_valid = 0u;
    Mp3FrameHeader fallback;
    id3_zero((BYTE *)&fallback, (DWORD)sizeof(fallback));

    while (pos + 4u <= end) {
        if (buf[pos] == 0xFFu && (buf[pos + 1u] & 0xE0u) == 0xE0u) {
            Mp3FrameHeader h;
            if (mp3_parse_frame_header(id3_read_be32(buf + pos), &h) == ID3_OK) {
                h.offset = pos;
                if (!fallback_valid) {
                    fallback = h;
                    fallback_valid = 1u;
                }
                DWORD next_pos = pos + h.frame_length;
                if (next_pos + 4u <= end) {
                    Mp3FrameHeader h2;
                    if (mp3_parse_frame_header(id3_read_be32(buf + next_pos), &h2) == ID3_OK &&
                        h2.version == h.version &&
                        h2.layer == h.layer &&
                        h2.sample_rate == h.sample_rate) {
                        *out = h;
                        return ID3_OK;
                    }
                } else {
                    *out = h;
                    return ID3_OK;
                }
            }
        }
        pos++;
    }

    if (fallback_valid) {
        *out = fallback;
        return ID3_OK;
    }
    return ID3_ERR_NOT_FOUND;
}

WASM_EXPORT LONG mp3_count_frames(const BYTE *buf, DWORD len, DWORD start_offset) {
    if (!buf) {
        return ID3_ERR_INVALID;
    }
    Mp3FrameHeader first;
    LONG rc = mp3_find_first_frame(buf, len, start_offset, &first);
    if (rc != ID3_OK) {
        return rc;
    }
    DWORD end = len;
    if (end >= ID3V1_TAG_SIZE && id3v1_has_tag(buf, end)) {
        end -= ID3V1_TAG_SIZE;
    }

    DWORD pos = first.offset;
    DWORD count = 0u;
    while (pos + 4u <= end) {
        Mp3FrameHeader h;
        if (mp3_parse_frame_header(id3_read_be32(buf + pos), &h) != ID3_OK) {
            break;
        }
        if (h.version != first.version || h.layer != first.layer ||
            h.sample_rate != first.sample_rate || h.frame_length == 0u) {
            break;
        }
        count++;
        pos += h.frame_length;
    }
    return (LONG)count;
}

/* ---- Xing / Info / VBRI VBR header parser ---- */

INTERNAL LONG mp3_try_parse_xing(const BYTE *buf, DWORD len, DWORD off,
                                 Mp3VbrHeader *out) {
    if (off + 8u > len) {
        return ID3_ERR_NOT_FOUND;
    }
    BYTE is_xing = (buf[off] == 'X' && buf[off + 1u] == 'i' &&
                    buf[off + 2u] == 'n' && buf[off + 3u] == 'g') ? 1u : 0u;
    BYTE is_info = (buf[off] == 'I' && buf[off + 1u] == 'n' &&
                    buf[off + 2u] == 'f' && buf[off + 3u] == 'o') ? 1u : 0u;
    if (!is_xing && !is_info) {
        return ID3_ERR_NOT_FOUND;
    }

    DWORD flags = id3_read_be32(buf + off + 4u);
    DWORD p = off + 8u;

    out->type   = is_xing ? MP3_VBR_XING : MP3_VBR_INFO;
    out->offset = off;
    out->flags  = flags;

    if ((flags & MP3_XING_FLAG_FRAMES) != 0u) {
        if (p + 4u > len) return ID3_ERR_TRUNCATED;
        out->has_frames = 1u;
        out->frames = id3_read_be32(buf + p);
        p += 4u;
    }
    if ((flags & MP3_XING_FLAG_BYTES) != 0u) {
        if (p + 4u > len) return ID3_ERR_TRUNCATED;
        out->has_bytes = 1u;
        out->bytes = id3_read_be32(buf + p);
        p += 4u;
    }
    if ((flags & MP3_XING_FLAG_TOC) != 0u) {
        if (p + 100u > len) return ID3_ERR_TRUNCATED;
        out->has_toc = 1u;
        id3_copy(out->toc, buf + p, 100u);
        p += 100u;
    }
    if ((flags & MP3_XING_FLAG_QUALITY) != 0u) {
        if (p + 4u > len) return ID3_ERR_TRUNCATED;
        out->quality = id3_read_be32(buf + p);
        p += 4u;
    }

    /* Optional LAME / Lavf extension tag (9-byte version + 24-byte info) */
    if (p + 9u <= len &&
        ((buf[p] == 'L' && buf[p + 1u] == 'A' && buf[p + 2u] == 'M' && buf[p + 3u] == 'E') ||
         (buf[p] == 'L' && buf[p + 1u] == 'a' && buf[p + 2u] == 'v' && buf[p + 3u] == 'f') ||
         (buf[p] == 'L' && buf[p + 1u] == 'a' && buf[p + 2u] == 'v' && buf[p + 3u] == 'c'))) {
        out->has_lame = 1u;
        id3_copy(out->lame_version, buf + p, 9u);
        out->lame_version[9] = 0u;
        /* Delay (12 bits) + padding (12 bits) live at offset +21 within LAME header */
        if (p + 24u <= len) {
            DWORD d0 = buf[p + 21u];
            DWORD d1 = buf[p + 22u];
            DWORD d2 = buf[p + 23u];
            out->encoder_delay   = (d0 << 4) | (d1 >> 4);
            out->encoder_padding = ((d1 & 0x0Fu) << 8) | d2;
        }
    }

    return ID3_OK;
}

WASM_EXPORT LONG mp3_parse_vbr_header(const BYTE *buf, DWORD len,
                                      DWORD frame_offset,
                                      const Mp3FrameHeader *hdr,
                                      Mp3VbrHeader *out) {
    if (!buf || !hdr || !out) {
        return ID3_ERR_INVALID;
    }
    id3_zero((BYTE *)out, (DWORD)sizeof(*out));

    /* Check standard Xing/Info offset (4 + side_info), and with 2-byte CRC if present */
    DWORD xing_off = frame_offset + 4u + hdr->side_info_size;
    LONG rc = mp3_try_parse_xing(buf, len, xing_off, out);
    if (rc == ID3_OK || rc == ID3_ERR_TRUNCATED) {
        return rc;
    }
    if (hdr->has_crc) {
        rc = mp3_try_parse_xing(buf, len, xing_off + 2u, out);
        if (rc == ID3_OK || rc == ID3_ERR_TRUNCATED) {
            return rc;
        }
    }

    /* Check Fraunhofer VBRI header at frame_offset + 4 + 32 */
    DWORD vbri_off = frame_offset + 36u;
    if (vbri_off + 26u <= len &&
        buf[vbri_off] == 'V' && buf[vbri_off + 1u] == 'B' &&
        buf[vbri_off + 2u] == 'R' && buf[vbri_off + 3u] == 'I') {
        out->type                  = MP3_VBR_VBRI;
        out->offset                = vbri_off;
        out->vbri_version          = id3_read_be16(buf + vbri_off + 4u);
        out->vbri_delay            = id3_read_be16(buf + vbri_off + 6u);
        out->quality               = id3_read_be16(buf + vbri_off + 8u);
        out->has_bytes             = 1u;
        out->bytes                 = id3_read_be32(buf + vbri_off + 10u);
        out->has_frames            = 1u;
        out->frames                = id3_read_be32(buf + vbri_off + 14u);
        out->vbri_toc_entries      = id3_read_be16(buf + vbri_off + 18u);
        out->vbri_toc_scale        = id3_read_be16(buf + vbri_off + 20u);
        out->vbri_toc_entry_size   = id3_read_be16(buf + vbri_off + 22u);
        out->vbri_frames_per_entry = id3_read_be16(buf + vbri_off + 24u);
        return ID3_OK;
    }

    return ID3_ERR_NOT_FOUND;
}

/* ---- High-level MP3 stream info extractor ---- */

WASM_EXPORT LONG mp3_parse_stream_info(const BYTE *buf, DWORD len, Mp3StreamInfo *out) {
    if (!buf || !out) {
        return ID3_ERR_INVALID;
    }
    id3_zero((BYTE *)out, (DWORD)sizeof(*out));

    DWORD audio_off = 0u;
    if (id3v2_has_header(buf, len)) {
        Id3v2Header id3h;
        if (id3v2_parse_header(buf, len, &id3h) == ID3_OK) {
            out->has_id3v2   = 1u;
            out->id3v2_major = id3h.major_version;
            out->id3v2_size  = id3h.total_size;
            if (id3h.total_size < len) {
                audio_off = id3h.total_size;
            }
        }
    }

    DWORD end = len;
    if (end >= ID3V1_TAG_SIZE && id3v1_has_tag(buf, end)) {
        out->has_id3v1 = 1u;
        end -= ID3V1_TAG_SIZE;
    }

    LONG frc = mp3_find_first_frame(buf, len, audio_off, &out->first_frame);
    if (frc != ID3_OK) {
        return frc;
    }

    out->audio_offset = out->first_frame.offset;
    out->audio_bytes  = (end > out->audio_offset) ? (end - out->audio_offset) : 0u;

    LONG vrc = mp3_parse_vbr_header(buf, len, out->first_frame.offset,
                                    &out->first_frame, &out->vbr);
    if (vrc == ID3_OK) {
        out->has_vbr = 1u;
        if (out->vbr.has_frames && out->vbr.frames > 0u) {
            out->total_frames = out->vbr.frames;
        }
    }

    DWORD sr = out->first_frame.sample_rate;
    DWORD spf = out->first_frame.samples_per_frame;
    if (out->total_frames > 0u && sr > 0u) {
        QWORD total_samples = (QWORD)out->total_frames * (QWORD)spf;
        out->duration_ms = (DWORD)((total_samples * 1000ULL) / (QWORD)sr);
        if (out->duration_ms > 0u) {
            DWORD bytes = (out->vbr.has_bytes && out->vbr.bytes > 0u)
                ? out->vbr.bytes : out->audio_bytes;
            out->avg_bitrate_kbps = (DWORD)(((QWORD)bytes * 8ULL) / (QWORD)out->duration_ms);
        }
    } else if (out->first_frame.bitrate_kbps > 0u) {
        out->avg_bitrate_kbps = out->first_frame.bitrate_kbps;
        out->duration_ms = (DWORD)(((QWORD)out->audio_bytes * 8ULL) /
                                   (QWORD)out->first_frame.bitrate_kbps);
    }

    return ID3_OK;
}
