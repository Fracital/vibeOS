/*
 * Modern OpenSSH SFTP v3 (draft-ietf-secsh-filexfer-02) wire-format packet
 * encoder and decoder ported to standalone C for wasm32-freestanding.
 *
 * Specifications:
 *   - IETF draft-ietf-secsh-filexfer-02 (SSH File Transfer Protocol, v3):
 *       Section 3:   General Packet Format (4-byte length + 1-byte type)
 *       Section 4:   Protocol Initialization (INIT=1, VERSION=2, extensions)
 *       Section 5:   File Attributes (SIZE, UIDGID, PERMISSIONS, ACMODTIME,
 *                    EXTENDED)
 *       Section 6:   Requests (OPEN=3, CLOSE=4, READ=5, WRITE=6, LSTAT=7,
 *                    FSTAT=8, SETSTAT=9, FSETSTAT=10, OPENDIR=11, READDIR=12,
 *                    REMOVE=13, MKDIR=14, RMDIR=15, REALPATH=16, STAT=17,
 *                    RENAME=18, READLINK=19, SYMLINK=20)
 *       Section 7:   Responses (STATUS=101, HANDLE=102, DATA=103, NAME=104,
 *                    ATTRS=105)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (BYTE / uint8_t only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  LONG;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module ABI & static scratch buffers ---- */

#define SFTP_ABI_VERSION          0x00010000u
#define SFTP_SCRATCH_SIZE         16384u
#define SFTP_MAX_PACKET_LEN       65536u
#define SFTP_MAX_EXTENSIONS       16u
#define SFTP_MAX_NAME_ENTRIES     64u

static BYTE g_sftp_scratch[SFTP_SCRATCH_SIZE];

/* ---- Return / error codes ---- */

#define SFTP_OK                    0
#define SFTP_ERR_INVALID          -1
#define SFTP_ERR_BUFFER_SMALL     -2
#define SFTP_ERR_TRUNCATED        -3
#define SFTP_ERR_BAD_LENGTH       -4
#define SFTP_ERR_BAD_TYPE         -5
#define SFTP_ERR_BAD_VERSION      -6
#define SFTP_ERR_OVERFLOW         -7
#define SFTP_ERR_BAD_ATTRS        -8
#define SFTP_ERR_TOO_MANY         -9
#define SFTP_ERR_TRAILING_DATA   -10

/* ---- Protocol constants (draft-ietf-secsh-filexfer-02) ---- */

#define SSH_FILEXFER_VERSION       3u

#define SSH_FXP_INIT               1u
#define SSH_FXP_VERSION            2u
#define SSH_FXP_OPEN               3u
#define SSH_FXP_CLOSE              4u
#define SSH_FXP_READ               5u
#define SSH_FXP_WRITE              6u
#define SSH_FXP_LSTAT              7u
#define SSH_FXP_FSTAT              8u
#define SSH_FXP_SETSTAT            9u
#define SSH_FXP_FSETSTAT          10u
#define SSH_FXP_OPENDIR           11u
#define SSH_FXP_READDIR           12u
#define SSH_FXP_REMOVE            13u
#define SSH_FXP_MKDIR             14u
#define SSH_FXP_RMDIR             15u
#define SSH_FXP_REALPATH          16u
#define SSH_FXP_STAT              17u
#define SSH_FXP_RENAME            18u
#define SSH_FXP_READLINK          19u
#define SSH_FXP_SYMLINK           20u

#define SSH_FXP_STATUS           101u
#define SSH_FXP_HANDLE           102u
#define SSH_FXP_DATA             103u
#define SSH_FXP_NAME             104u
#define SSH_FXP_ATTRS            105u

/* Open flags (pflags) */
#define SSH_FXF_READ              0x00000001u
#define SSH_FXF_WRITE             0x00000002u
#define SSH_FXF_APPEND            0x00000004u
#define SSH_FXF_CREAT             0x00000008u
#define SSH_FXF_TRUNC             0x00000010u
#define SSH_FXF_EXCL              0x00000020u

/* File attribute flags */
#define SSH_FILEXFER_ATTR_SIZE        0x00000001u
#define SSH_FILEXFER_ATTR_UIDGID      0x00000002u
#define SSH_FILEXFER_ATTR_PERMISSIONS 0x00000004u
#define SSH_FILEXFER_ATTR_ACMODTIME   0x00000008u
#define SSH_FILEXFER_ATTR_EXTENDED    0x80000000u

/* Status / error codes */
#define SSH_FX_OK                  0u
#define SSH_FX_EOF                 1u
#define SSH_FX_NO_SUCH_FILE        2u
#define SSH_FX_PERMISSION_DENIED   3u
#define SSH_FX_FAILURE             4u
#define SSH_FX_BAD_MESSAGE         5u
#define SSH_FX_NO_CONNECTION       6u
#define SSH_FX_CONNECTION_LOST     7u
#define SSH_FX_OP_UNSUPPORTED      8u

/* ---- Data structures (all unsigned / fixed-width fields) ---- */

typedef struct {
    DWORD flags;
    QWORD size;
    DWORD uid;
    DWORD gid;
    DWORD permissions;
    DWORD atime;
    DWORD mtime;
    DWORD ext_count;
} SFTP_ATTRS;

typedef struct {
    DWORD name_off;
    DWORD name_len;
    DWORD data_off;
    DWORD data_len;
} SFTP_EXT_PAIR;

typedef struct {
    DWORD filename_off;
    DWORD filename_len;
    DWORD longname_off;
    DWORD longname_len;
    SFTP_ATTRS attrs;
    DWORD attrs_wire_off;
    DWORD attrs_wire_len;
} SFTP_NAME_ENTRY;

typedef struct {
    DWORD wire_len;      /* 4-byte length field (type + payload) */
    DWORD type;          /* 1-byte SSH_FXP_* */
    DWORD payload_off;   /* offset into frame buffer (always 5) */
    DWORD payload_len;   /* wire_len - 1 */
} SFTP_FRAME;

typedef struct {
    DWORD version;
    DWORD ext_count;
    DWORD ext_wire_off;
    DWORD ext_wire_len;
} SFTP_INIT_VERSION;

typedef struct {
    DWORD id;
    DWORD status;
    DWORD msg_off;
    DWORD msg_len;
    DWORD lang_off;
    DWORD lang_len;
} SFTP_STATUS_MSG;

typedef struct {
    DWORD id;
    DWORD path_off;
    DWORD path_len;
    DWORD pflags;
    SFTP_ATTRS attrs;
} SFTP_OPEN_REQ;

typedef struct {
    DWORD id;
    DWORD handle_off;
    DWORD handle_len;
    QWORD offset;
    DWORD len;
} SFTP_READ_REQ;

typedef struct {
    DWORD id;
    DWORD handle_off;
    DWORD handle_len;
    QWORD offset;
    DWORD data_off;
    DWORD data_len;
} SFTP_WRITE_REQ;

typedef struct {
    DWORD id;
    DWORD str1_off;
    DWORD str1_len;
    DWORD str2_off;
    DWORD str2_len;
} SFTP_TWO_STR_REQ;

typedef struct {
    DWORD id;
    DWORD str_off;
    DWORD str_len;
} SFTP_ONE_STR_MSG;

typedef struct {
    DWORD id;
    DWORD str_off;
    DWORD str_len;
    SFTP_ATTRS attrs;
} SFTP_STR_ATTRS_MSG;

typedef struct {
    DWORD id;
    DWORD count;
    DWORD entries_wire_off;
    DWORD entries_wire_len;
} SFTP_NAME_HEADER;

/* ---- Static work arrays (kept off the 64 KiB wasm32 stack) ---- */

static SFTP_EXT_PAIR   g_ext_pairs[SFTP_MAX_EXTENSIONS];
static SFTP_NAME_ENTRY g_name_entries[SFTP_MAX_NAME_ENTRIES];

/* ---- Freestanding byte primitives (no libc imports) ---- */

INTERNAL void sftp_copy(BYTE *dst, const BYTE *src, DWORD len) {
    DWORD i;
    volatile BYTE *vdst = dst;
    const volatile BYTE *vsrc = src;
    for (i = 0u; i < len; i++) {
        vdst[i] = vsrc[i];
    }
}

INTERNAL void sftp_zero(BYTE *dst, DWORD len) {
    DWORD i;
    volatile BYTE *vdst = dst;
    for (i = 0u; i < len; i++) {
        vdst[i] = 0u;
    }
}

INTERNAL DWORD sftp_cstr_len(const char *s) {
    DWORD n = 0u;
    if (s == NULL) {
        return 0u;
    }
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

/* ---- Big-endian primitive helpers ---- */

INTERNAL DWORD read_u32_be(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8)  |
           ((DWORD)p[3]);
}

INTERNAL void write_u32_be(BYTE *p, DWORD v) {
    p[0] = (BYTE)((v >> 24) & 0xFFu);
    p[1] = (BYTE)((v >> 16) & 0xFFu);
    p[2] = (BYTE)((v >> 8)  & 0xFFu);
    p[3] = (BYTE)(v & 0xFFu);
}

INTERNAL QWORD read_u64_be(const BYTE *p) {
    QWORD hi = (QWORD)read_u32_be(p);
    QWORD lo = (QWORD)read_u32_be(p + 4u);
    return (hi << 32) | lo;
}

INTERNAL void write_u64_be(BYTE *p, QWORD v) {
    write_u32_be(p,      (DWORD)((v >> 32) & 0xFFFFFFFFu));
    write_u32_be(p + 4u, (DWORD)(v & 0xFFFFFFFFu));
}

/* ---- Safe cursor writer / reader ---- */

typedef struct {
    BYTE *buf;
    DWORD cap;
    DWORD pos;
} SFTP_WRITER;

typedef struct {
    const BYTE *buf;
    DWORD len;
    DWORD pos;
} SFTP_READER;

INTERNAL LONG wr_u8(SFTP_WRITER *w, BYTE v) {
    if (w->pos >= w->cap) {
        return SFTP_ERR_BUFFER_SMALL;
    }
    w->buf[w->pos++] = v;
    return SFTP_OK;
}

INTERNAL LONG wr_u32(SFTP_WRITER *w, DWORD v) {
    if (w->cap - w->pos < 4u) {
        return SFTP_ERR_BUFFER_SMALL;
    }
    write_u32_be(w->buf + w->pos, v);
    w->pos += 4u;
    return SFTP_OK;
}

INTERNAL LONG wr_u64(SFTP_WRITER *w, QWORD v) {
    if (w->cap - w->pos < 8u) {
        return SFTP_ERR_BUFFER_SMALL;
    }
    write_u64_be(w->buf + w->pos, v);
    w->pos += 8u;
    return SFTP_OK;
}

INTERNAL LONG wr_bytes(SFTP_WRITER *w, const BYTE *data, DWORD len) {
    if (len > 0u && data == NULL) {
        return SFTP_ERR_INVALID;
    }
    if (w->cap - w->pos < len) {
        return SFTP_ERR_BUFFER_SMALL;
    }
    if (len > 0u) {
        sftp_copy(w->buf + w->pos, data, len);
        w->pos += len;
    }
    return SFTP_OK;
}

INTERNAL LONG wr_string(SFTP_WRITER *w, const BYTE *data, DWORD len) {
    LONG rc;
    if (len > SFTP_MAX_PACKET_LEN) {
        return SFTP_ERR_OVERFLOW;
    }
    rc = wr_u32(w, len);
    if (rc != SFTP_OK) {
        return rc;
    }
    return wr_bytes(w, data, len);
}

INTERNAL LONG wr_begin(SFTP_WRITER *w, BYTE *out, DWORD out_cap, BYTE pkt_type) {
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    if (out_cap < 5u) {
        return SFTP_ERR_BUFFER_SMALL;
    }
    w->buf = out;
    w->cap = out_cap;
    w->pos = 4u; /* reserve 4-byte length prefix */
    return wr_u8(w, pkt_type);
}

INTERNAL LONG wr_finish(SFTP_WRITER *w) {
    DWORD pkt_len;
    if (w->pos < 5u) {
        return SFTP_ERR_INVALID;
    }
    pkt_len = w->pos - 4u;
    if (pkt_len > SFTP_MAX_PACKET_LEN) {
        return SFTP_ERR_OVERFLOW;
    }
    write_u32_be(w->buf, pkt_len);
    return (LONG)w->pos;
}

INTERNAL LONG rd_u32(SFTP_READER *r, DWORD *out) {
    if (r->len - r->pos < 4u) {
        return SFTP_ERR_TRUNCATED;
    }
    *out = read_u32_be(r->buf + r->pos);
    r->pos += 4u;
    return SFTP_OK;
}

INTERNAL LONG rd_u64(SFTP_READER *r, QWORD *out) {
    if (r->len - r->pos < 8u) {
        return SFTP_ERR_TRUNCATED;
    }
    *out = read_u64_be(r->buf + r->pos);
    r->pos += 8u;
    return SFTP_OK;
}

INTERNAL LONG rd_string_ref(SFTP_READER *r, DWORD *out_off, DWORD *out_len) {
    DWORD slen;
    LONG rc = rd_u32(r, &slen);
    if (rc != SFTP_OK) {
        return rc;
    }
    if (slen > r->len - r->pos) {
        return SFTP_ERR_TRUNCATED;
    }
    *out_off = r->pos;
    *out_len = slen;
    r->pos += slen;
    return SFTP_OK;
}

/* ---- ATTRS internal helpers ---- */

INTERNAL LONG attrs_encode(SFTP_WRITER *w, const SFTP_ATTRS *a,
                           const BYTE *ext_raw, DWORD ext_raw_len) {
    LONG rc;
    DWORD flags;

    if (a == NULL) {
        return wr_u32(w, 0u);
    }

    flags = a->flags;
    rc = wr_u32(w, flags);
    if (rc != SFTP_OK) {
        return rc;
    }
    if ((flags & SSH_FILEXFER_ATTR_SIZE) != 0u) {
        rc = wr_u64(w, a->size);
        if (rc != SFTP_OK) {
            return rc;
        }
    }
    if ((flags & SSH_FILEXFER_ATTR_UIDGID) != 0u) {
        rc = wr_u32(w, a->uid);
        if (rc != SFTP_OK) {
            return rc;
        }
        rc = wr_u32(w, a->gid);
        if (rc != SFTP_OK) {
            return rc;
        }
    }
    if ((flags & SSH_FILEXFER_ATTR_PERMISSIONS) != 0u) {
        rc = wr_u32(w, a->permissions);
        if (rc != SFTP_OK) {
            return rc;
        }
    }
    if ((flags & SSH_FILEXFER_ATTR_ACMODTIME) != 0u) {
        rc = wr_u32(w, a->atime);
        if (rc != SFTP_OK) {
            return rc;
        }
        rc = wr_u32(w, a->mtime);
        if (rc != SFTP_OK) {
            return rc;
        }
    }
    if ((flags & SSH_FILEXFER_ATTR_EXTENDED) != 0u) {
        rc = wr_u32(w, a->ext_count);
        if (rc != SFTP_OK) {
            return rc;
        }
        if (ext_raw_len > 0u) {
            rc = wr_bytes(w, ext_raw, ext_raw_len);
            if (rc != SFTP_OK) {
                return rc;
            }
        } else if (a->ext_count > 0u) {
            return SFTP_ERR_INVALID;
        }
    }
    return SFTP_OK;
}

INTERNAL LONG attrs_decode(SFTP_READER *r, SFTP_ATTRS *out,
                           DWORD *out_ext_count, SFTP_EXT_PAIR *out_exts,
                           DWORD max_exts) {
    LONG rc;
    DWORD flags;
    DWORD i;
    DWORD n;

    sftp_zero((BYTE *)out, (DWORD)sizeof(SFTP_ATTRS));
    rc = rd_u32(r, &flags);
    if (rc != SFTP_OK) {
        return rc;
    }
    out->flags = flags;

    if ((flags & SSH_FILEXFER_ATTR_SIZE) != 0u) {
        rc = rd_u64(r, &out->size);
        if (rc != SFTP_OK) {
            return rc;
        }
    }
    if ((flags & SSH_FILEXFER_ATTR_UIDGID) != 0u) {
        rc = rd_u32(r, &out->uid);
        if (rc != SFTP_OK) {
            return rc;
        }
        rc = rd_u32(r, &out->gid);
        if (rc != SFTP_OK) {
            return rc;
        }
    }
    if ((flags & SSH_FILEXFER_ATTR_PERMISSIONS) != 0u) {
        rc = rd_u32(r, &out->permissions);
        if (rc != SFTP_OK) {
            return rc;
        }
    }
    if ((flags & SSH_FILEXFER_ATTR_ACMODTIME) != 0u) {
        rc = rd_u32(r, &out->atime);
        if (rc != SFTP_OK) {
            return rc;
        }
        rc = rd_u32(r, &out->mtime);
        if (rc != SFTP_OK) {
            return rc;
        }
    }
    if ((flags & SSH_FILEXFER_ATTR_EXTENDED) != 0u) {
        rc = rd_u32(r, &n);
        if (rc != SFTP_OK) {
            return rc;
        }
        if (n > SFTP_MAX_EXTENSIONS) {
            return SFTP_ERR_TOO_MANY;
        }
        out->ext_count = n;
        for (i = 0u; i < n; i++) {
            DWORD k_off = 0u, k_len = 0u, v_off = 0u, v_len = 0u;
            rc = rd_string_ref(r, &k_off, &k_len);
            if (rc != SFTP_OK) {
                return rc;
            }
            rc = rd_string_ref(r, &v_off, &v_len);
            if (rc != SFTP_OK) {
                return rc;
            }
            if (out_exts != NULL && i < max_exts) {
                out_exts[i].name_off = k_off;
                out_exts[i].name_len = k_len;
                out_exts[i].data_off = v_off;
                out_exts[i].data_len = v_len;
            }
        }
        if (out_ext_count != NULL) {
            *out_ext_count = n;
        }
    } else {
        if (out_ext_count != NULL) {
            *out_ext_count = 0u;
        }
    }
    return SFTP_OK;
}

/* ---- Generic frame decoder ---- */

INTERNAL LONG frame_open(const BYTE *buf, DWORD buf_len, SFTP_FRAME *out,
                         SFTP_READER *r) {
    DWORD wire_len;
    if (buf == NULL || out == NULL || r == NULL) {
        return SFTP_ERR_INVALID;
    }
    if (buf_len < 5u) {
        return SFTP_ERR_TRUNCATED;
    }
    wire_len = read_u32_be(buf);
    if (wire_len < 1u || wire_len > SFTP_MAX_PACKET_LEN) {
        return SFTP_ERR_BAD_LENGTH;
    }
    if (buf_len - 4u < wire_len) {
        return SFTP_ERR_TRUNCATED;
    }
    out->wire_len = wire_len;
    out->type = (DWORD)buf[4];
    out->payload_off = 5u;
    out->payload_len = wire_len - 1u;

    r->buf = buf;
    r->len = 4u + wire_len;
    r->pos = 5u;
    return SFTP_OK;
}

/* ---- Shared packet encoder helpers ---- */

INTERNAL LONG encode_one_str(BYTE *out, DWORD out_cap, BYTE pkt_type,
                             DWORD id, const BYTE *s, DWORD s_len) {
    SFTP_WRITER w;
    LONG rc = wr_begin(&w, out, out_cap, pkt_type);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, id);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, s, s_len);
    if (rc != SFTP_OK) { return rc; }
    return wr_finish(&w);
}

INTERNAL LONG encode_two_str(BYTE *out, DWORD out_cap, BYTE pkt_type,
                             DWORD id,
                             const BYTE *s1, DWORD s1_len,
                             const BYTE *s2, DWORD s2_len) {
    SFTP_WRITER w;
    LONG rc = wr_begin(&w, out, out_cap, pkt_type);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, id);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, s1, s1_len);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, s2, s2_len);
    if (rc != SFTP_OK) { return rc; }
    return wr_finish(&w);
}

INTERNAL LONG encode_str_attrs(BYTE *out, DWORD out_cap, BYTE pkt_type,
                               DWORD id, const BYTE *s, DWORD s_len,
                               const SFTP_ATTRS *attrs,
                               const BYTE *ext_raw, DWORD ext_raw_len) {
    SFTP_WRITER w;
    LONG rc = wr_begin(&w, out, out_cap, pkt_type);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, id);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, s, s_len);
    if (rc != SFTP_OK) { return rc; }
    rc = attrs_encode(&w, attrs, ext_raw, ext_raw_len);
    if (rc != SFTP_OK) { return rc; }
    return wr_finish(&w);
}

INTERNAL LONG decode_one_str(const BYTE *buf, DWORD buf_len, DWORD expect_type,
                             SFTP_ONE_STR_MSG *out) {
    SFTP_FRAME f;
    SFTP_READER r;
    LONG rc;
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    rc = frame_open(buf, buf_len, &f, &r);
    if (rc != SFTP_OK) { return rc; }
    if (f.type != expect_type) { return SFTP_ERR_BAD_TYPE; }
    rc = rd_u32(&r, &out->id);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_string_ref(&r, &out->str_off, &out->str_len);
    if (rc != SFTP_OK) { return rc; }
    if (r.pos != r.len) { return SFTP_ERR_TRAILING_DATA; }
    return SFTP_OK;
}

INTERNAL LONG decode_two_str(const BYTE *buf, DWORD buf_len, DWORD expect_type,
                             SFTP_TWO_STR_REQ *out) {
    SFTP_FRAME f;
    SFTP_READER r;
    LONG rc;
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    rc = frame_open(buf, buf_len, &f, &r);
    if (rc != SFTP_OK) { return rc; }
    if (f.type != expect_type) { return SFTP_ERR_BAD_TYPE; }
    rc = rd_u32(&r, &out->id);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_string_ref(&r, &out->str1_off, &out->str1_len);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_string_ref(&r, &out->str2_off, &out->str2_len);
    if (rc != SFTP_OK) { return rc; }
    if (r.pos != r.len) { return SFTP_ERR_TRAILING_DATA; }
    return SFTP_OK;
}

INTERNAL LONG decode_str_attrs(const BYTE *buf, DWORD buf_len, DWORD expect_type,
                               SFTP_STR_ATTRS_MSG *out) {
    SFTP_FRAME f;
    SFTP_READER r;
    LONG rc;
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    rc = frame_open(buf, buf_len, &f, &r);
    if (rc != SFTP_OK) { return rc; }
    if (f.type != expect_type) { return SFTP_ERR_BAD_TYPE; }
    rc = rd_u32(&r, &out->id);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_string_ref(&r, &out->str_off, &out->str_len);
    if (rc != SFTP_OK) { return rc; }
    rc = attrs_decode(&r, &out->attrs, NULL, g_ext_pairs, SFTP_MAX_EXTENSIONS);
    if (rc != SFTP_OK) { return rc; }
    if (r.pos != r.len) { return SFTP_ERR_TRAILING_DATA; }
    return SFTP_OK;
}

/* ============================================================================
 * Public WASM exports
 * ============================================================================ */

WASM_EXPORT DWORD sftp_abi_version(void) {
    return SFTP_ABI_VERSION;
}

WASM_EXPORT DWORD sftp_protocol_version(void) {
    return SSH_FILEXFER_VERSION;
}

WASM_EXPORT BYTE *sftp_scratch_ptr(void) {
    return g_sftp_scratch;
}

WASM_EXPORT DWORD sftp_scratch_size(void) {
    return SFTP_SCRATCH_SIZE;
}

WASM_EXPORT LONG sftp_status_name(DWORD status, BYTE *out, DWORD out_cap) {
    const char *name;
    DWORD len;
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    switch (status) {
        case SSH_FX_OK:                name = "SSH_FX_OK"; break;
        case SSH_FX_EOF:               name = "SSH_FX_EOF"; break;
        case SSH_FX_NO_SUCH_FILE:      name = "SSH_FX_NO_SUCH_FILE"; break;
        case SSH_FX_PERMISSION_DENIED: name = "SSH_FX_PERMISSION_DENIED"; break;
        case SSH_FX_FAILURE:           name = "SSH_FX_FAILURE"; break;
        case SSH_FX_BAD_MESSAGE:       name = "SSH_FX_BAD_MESSAGE"; break;
        case SSH_FX_NO_CONNECTION:     name = "SSH_FX_NO_CONNECTION"; break;
        case SSH_FX_CONNECTION_LOST:   name = "SSH_FX_CONNECTION_LOST"; break;
        case SSH_FX_OP_UNSUPPORTED:    name = "SSH_FX_OP_UNSUPPORTED"; break;
        default:                       name = "SSH_FX_UNKNOWN"; break;
    }
    len = sftp_cstr_len(name);
    if (out_cap < len + 1u) {
        return SFTP_ERR_BUFFER_SMALL;
    }
    sftp_copy(out, (const BYTE *)name, len);
    out[len] = 0u;
    return (LONG)len;
}

WASM_EXPORT LONG sftp_packet_type_name(DWORD type, BYTE *out, DWORD out_cap) {
    const char *name;
    DWORD len;
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    switch (type) {
        case SSH_FXP_INIT:     name = "SSH_FXP_INIT"; break;
        case SSH_FXP_VERSION:  name = "SSH_FXP_VERSION"; break;
        case SSH_FXP_OPEN:     name = "SSH_FXP_OPEN"; break;
        case SSH_FXP_CLOSE:    name = "SSH_FXP_CLOSE"; break;
        case SSH_FXP_READ:     name = "SSH_FXP_READ"; break;
        case SSH_FXP_WRITE:    name = "SSH_FXP_WRITE"; break;
        case SSH_FXP_LSTAT:    name = "SSH_FXP_LSTAT"; break;
        case SSH_FXP_FSTAT:    name = "SSH_FXP_FSTAT"; break;
        case SSH_FXP_SETSTAT:  name = "SSH_FXP_SETSTAT"; break;
        case SSH_FXP_FSETSTAT: name = "SSH_FXP_FSETSTAT"; break;
        case SSH_FXP_OPENDIR:  name = "SSH_FXP_OPENDIR"; break;
        case SSH_FXP_READDIR:  name = "SSH_FXP_READDIR"; break;
        case SSH_FXP_REMOVE:   name = "SSH_FXP_REMOVE"; break;
        case SSH_FXP_MKDIR:    name = "SSH_FXP_MKDIR"; break;
        case SSH_FXP_RMDIR:    name = "SSH_FXP_RMDIR"; break;
        case SSH_FXP_REALPATH: name = "SSH_FXP_REALPATH"; break;
        case SSH_FXP_STAT:     name = "SSH_FXP_STAT"; break;
        case SSH_FXP_RENAME:   name = "SSH_FXP_RENAME"; break;
        case SSH_FXP_READLINK: name = "SSH_FXP_READLINK"; break;
        case SSH_FXP_SYMLINK:  name = "SSH_FXP_SYMLINK"; break;
        case SSH_FXP_STATUS:   name = "SSH_FXP_STATUS"; break;
        case SSH_FXP_HANDLE:   name = "SSH_FXP_HANDLE"; break;
        case SSH_FXP_DATA:     name = "SSH_FXP_DATA"; break;
        case SSH_FXP_NAME:     name = "SSH_FXP_NAME"; break;
        case SSH_FXP_ATTRS:    name = "SSH_FXP_ATTRS"; break;
        default:               name = "SSH_FXP_UNKNOWN"; break;
    }
    len = sftp_cstr_len(name);
    if (out_cap < len + 1u) {
        return SFTP_ERR_BUFFER_SMALL;
    }
    sftp_copy(out, (const BYTE *)name, len);
    out[len] = 0u;
    return (LONG)len;
}

/* ---- Frame parsing ---- */

WASM_EXPORT LONG sftp_frame_decode(const BYTE *buf, DWORD buf_len, SFTP_FRAME *out) {
    SFTP_READER r;
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    return frame_open(buf, buf_len, out, &r);
}

/* ---- Extension pair helper (for INIT, VERSION, ATTRS EXTENDED) ---- */

WASM_EXPORT LONG sftp_ext_append(BYTE *buf, DWORD buf_cap, DWORD cur_len,
                                 const BYTE *name, DWORD name_len,
                                 const BYTE *data, DWORD data_len) {
    SFTP_WRITER w;
    LONG rc;
    if (buf == NULL || cur_len > buf_cap) {
        return SFTP_ERR_INVALID;
    }
    w.buf = buf;
    w.cap = buf_cap;
    w.pos = cur_len;
    rc = wr_string(&w, name, name_len);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, data, data_len);
    if (rc != SFTP_OK) { return rc; }
    return (LONG)w.pos;
}

WASM_EXPORT LONG sftp_ext_parse(const BYTE *buf, DWORD buf_len,
                                DWORD off, DWORD len,
                                SFTP_EXT_PAIR *out, DWORD max_exts) {
    SFTP_READER r;
    DWORD count = 0u;
    LONG rc;
    if (buf == NULL || off > buf_len || len > buf_len - off) {
        return SFTP_ERR_INVALID;
    }
    r.buf = buf;
    r.len = off + len;
    r.pos = off;
    while (r.pos < r.len) {
        DWORD k_off = 0u, k_len = 0u, v_off = 0u, v_len = 0u;
        rc = rd_string_ref(&r, &k_off, &k_len);
        if (rc != SFTP_OK) { return rc; }
        rc = rd_string_ref(&r, &v_off, &v_len);
        if (rc != SFTP_OK) { return rc; }
        if (out != NULL && count < max_exts) {
            out[count].name_off = k_off;
            out[count].name_len = k_len;
            out[count].data_off = v_off;
            out[count].data_len = v_len;
        }
        count++;
    }
    return (LONG)count;
}

/* ---- Standalone ATTRS encode / decode ---- */

WASM_EXPORT LONG sftp_attrs_encode(BYTE *out, DWORD out_cap,
                                   const SFTP_ATTRS *attrs,
                                   const BYTE *ext_raw, DWORD ext_raw_len) {
    SFTP_WRITER w;
    LONG rc;
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    w.buf = out;
    w.cap = out_cap;
    w.pos = 0u;
    rc = attrs_encode(&w, attrs, ext_raw, ext_raw_len);
    if (rc != SFTP_OK) { return rc; }
    return (LONG)w.pos;
}

WASM_EXPORT LONG sftp_attrs_decode(const BYTE *buf, DWORD buf_len,
                                   SFTP_ATTRS *out,
                                   SFTP_EXT_PAIR *out_exts, DWORD max_exts) {
    SFTP_READER r;
    LONG rc;
    if (buf == NULL || out == NULL) {
        return SFTP_ERR_INVALID;
    }
    r.buf = buf;
    r.len = buf_len;
    r.pos = 0u;
    rc = attrs_decode(&r, out, NULL, out_exts, max_exts);
    if (rc != SFTP_OK) { return rc; }
    return (LONG)r.pos;
}

/* ---- INIT (1) & VERSION (2) ---- */

WASM_EXPORT LONG sftp_encode_init(BYTE *out, DWORD out_cap, DWORD version,
                                  const BYTE *ext_raw, DWORD ext_raw_len) {
    SFTP_WRITER w;
    LONG rc = wr_begin(&w, out, out_cap, (BYTE)SSH_FXP_INIT);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, version);
    if (rc != SFTP_OK) { return rc; }
    if (ext_raw_len > 0u) {
        rc = wr_bytes(&w, ext_raw, ext_raw_len);
        if (rc != SFTP_OK) { return rc; }
    }
    return wr_finish(&w);
}

WASM_EXPORT LONG sftp_encode_version(BYTE *out, DWORD out_cap, DWORD version,
                                     const BYTE *ext_raw, DWORD ext_raw_len) {
    SFTP_WRITER w;
    LONG rc = wr_begin(&w, out, out_cap, (BYTE)SSH_FXP_VERSION);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, version);
    if (rc != SFTP_OK) { return rc; }
    if (ext_raw_len > 0u) {
        rc = wr_bytes(&w, ext_raw, ext_raw_len);
        if (rc != SFTP_OK) { return rc; }
    }
    return wr_finish(&w);
}

INTERNAL LONG decode_init_or_version(const BYTE *buf, DWORD buf_len,
                                     DWORD expect_type,
                                     SFTP_INIT_VERSION *out) {
    SFTP_FRAME f;
    SFTP_READER r;
    LONG rc;
    DWORD ext_off, ext_len, ext_count;

    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    rc = frame_open(buf, buf_len, &f, &r);
    if (rc != SFTP_OK) { return rc; }
    if (f.type != expect_type) { return SFTP_ERR_BAD_TYPE; }
    rc = rd_u32(&r, &out->version);
    if (rc != SFTP_OK) { return rc; }

    ext_off = r.pos;
    ext_len = r.len - r.pos;
    ext_count = 0u;
    while (r.pos < r.len) {
        DWORD k_off = 0u, k_len = 0u, v_off = 0u, v_len = 0u;
        rc = rd_string_ref(&r, &k_off, &k_len);
        if (rc != SFTP_OK) { return rc; }
        rc = rd_string_ref(&r, &v_off, &v_len);
        if (rc != SFTP_OK) { return rc; }
        if (ext_count < SFTP_MAX_EXTENSIONS) {
            g_ext_pairs[ext_count].name_off = k_off;
            g_ext_pairs[ext_count].name_len = k_len;
            g_ext_pairs[ext_count].data_off = v_off;
            g_ext_pairs[ext_count].data_len = v_len;
        }
        ext_count++;
    }
    out->ext_count = ext_count;
    out->ext_wire_off = ext_off;
    out->ext_wire_len = ext_len;
    return SFTP_OK;
}

WASM_EXPORT LONG sftp_decode_init(const BYTE *buf, DWORD buf_len,
                                  SFTP_INIT_VERSION *out) {
    return decode_init_or_version(buf, buf_len, SSH_FXP_INIT, out);
}

WASM_EXPORT LONG sftp_decode_version(const BYTE *buf, DWORD buf_len,
                                     SFTP_INIT_VERSION *out) {
    return decode_init_or_version(buf, buf_len, SSH_FXP_VERSION, out);
}

/* ---- OPEN (3) ---- */

WASM_EXPORT LONG sftp_encode_open(BYTE *out, DWORD out_cap, DWORD id,
                                  const BYTE *path, DWORD path_len,
                                  DWORD pflags, const SFTP_ATTRS *attrs,
                                  const BYTE *ext_raw, DWORD ext_raw_len) {
    SFTP_WRITER w;
    LONG rc = wr_begin(&w, out, out_cap, (BYTE)SSH_FXP_OPEN);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, id);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, path, path_len);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, pflags);
    if (rc != SFTP_OK) { return rc; }
    rc = attrs_encode(&w, attrs, ext_raw, ext_raw_len);
    if (rc != SFTP_OK) { return rc; }
    return wr_finish(&w);
}

WASM_EXPORT LONG sftp_decode_open(const BYTE *buf, DWORD buf_len,
                                  SFTP_OPEN_REQ *out) {
    SFTP_FRAME f;
    SFTP_READER r;
    LONG rc;
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    rc = frame_open(buf, buf_len, &f, &r);
    if (rc != SFTP_OK) { return rc; }
    if (f.type != SSH_FXP_OPEN) { return SFTP_ERR_BAD_TYPE; }
    rc = rd_u32(&r, &out->id);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_string_ref(&r, &out->path_off, &out->path_len);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_u32(&r, &out->pflags);
    if (rc != SFTP_OK) { return rc; }
    rc = attrs_decode(&r, &out->attrs, NULL, g_ext_pairs, SFTP_MAX_EXTENSIONS);
    if (rc != SFTP_OK) { return rc; }
    if (r.pos != r.len) { return SFTP_ERR_TRAILING_DATA; }
    return SFTP_OK;
}

/* ---- CLOSE (4) ---- */

WASM_EXPORT LONG sftp_encode_close(BYTE *out, DWORD out_cap, DWORD id,
                                   const BYTE *handle, DWORD handle_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_CLOSE, id, handle, handle_len);
}

WASM_EXPORT LONG sftp_decode_close(const BYTE *buf, DWORD buf_len,
                                   SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_CLOSE, out);
}

/* ---- READ (5) ---- */

WASM_EXPORT LONG sftp_encode_read(BYTE *out, DWORD out_cap, DWORD id,
                                  const BYTE *handle, DWORD handle_len,
                                  QWORD offset, DWORD len) {
    SFTP_WRITER w;
    LONG rc = wr_begin(&w, out, out_cap, (BYTE)SSH_FXP_READ);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, id);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, handle, handle_len);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u64(&w, offset);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, len);
    if (rc != SFTP_OK) { return rc; }
    return wr_finish(&w);
}

WASM_EXPORT LONG sftp_decode_read(const BYTE *buf, DWORD buf_len,
                                  SFTP_READ_REQ *out) {
    SFTP_FRAME f;
    SFTP_READER r;
    LONG rc;
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    rc = frame_open(buf, buf_len, &f, &r);
    if (rc != SFTP_OK) { return rc; }
    if (f.type != SSH_FXP_READ) { return SFTP_ERR_BAD_TYPE; }
    rc = rd_u32(&r, &out->id);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_string_ref(&r, &out->handle_off, &out->handle_len);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_u64(&r, &out->offset);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_u32(&r, &out->len);
    if (rc != SFTP_OK) { return rc; }
    if (r.pos != r.len) { return SFTP_ERR_TRAILING_DATA; }
    return SFTP_OK;
}

/* ---- WRITE (6) ---- */

WASM_EXPORT LONG sftp_encode_write(BYTE *out, DWORD out_cap, DWORD id,
                                   const BYTE *handle, DWORD handle_len,
                                   QWORD offset,
                                   const BYTE *data, DWORD data_len) {
    SFTP_WRITER w;
    LONG rc = wr_begin(&w, out, out_cap, (BYTE)SSH_FXP_WRITE);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, id);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, handle, handle_len);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u64(&w, offset);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, data, data_len);
    if (rc != SFTP_OK) { return rc; }
    return wr_finish(&w);
}

WASM_EXPORT LONG sftp_decode_write(const BYTE *buf, DWORD buf_len,
                                   SFTP_WRITE_REQ *out) {
    SFTP_FRAME f;
    SFTP_READER r;
    LONG rc;
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    rc = frame_open(buf, buf_len, &f, &r);
    if (rc != SFTP_OK) { return rc; }
    if (f.type != SSH_FXP_WRITE) { return SFTP_ERR_BAD_TYPE; }
    rc = rd_u32(&r, &out->id);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_string_ref(&r, &out->handle_off, &out->handle_len);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_u64(&r, &out->offset);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_string_ref(&r, &out->data_off, &out->data_len);
    if (rc != SFTP_OK) { return rc; }
    if (r.pos != r.len) { return SFTP_ERR_TRAILING_DATA; }
    return SFTP_OK;
}

/* ---- LSTAT (7), FSTAT (8), STAT (17) ---- */

WASM_EXPORT LONG sftp_encode_lstat(BYTE *out, DWORD out_cap, DWORD id,
                                   const BYTE *path, DWORD path_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_LSTAT, id, path, path_len);
}

WASM_EXPORT LONG sftp_decode_lstat(const BYTE *buf, DWORD buf_len,
                                   SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_LSTAT, out);
}

WASM_EXPORT LONG sftp_encode_fstat(BYTE *out, DWORD out_cap, DWORD id,
                                   const BYTE *handle, DWORD handle_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_FSTAT, id, handle, handle_len);
}

WASM_EXPORT LONG sftp_decode_fstat(const BYTE *buf, DWORD buf_len,
                                   SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_FSTAT, out);
}

WASM_EXPORT LONG sftp_encode_stat(BYTE *out, DWORD out_cap, DWORD id,
                                  const BYTE *path, DWORD path_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_STAT, id, path, path_len);
}

WASM_EXPORT LONG sftp_decode_stat(const BYTE *buf, DWORD buf_len,
                                  SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_STAT, out);
}

/* ---- SETSTAT (9) & FSETSTAT (10) ---- */

WASM_EXPORT LONG sftp_encode_setstat(BYTE *out, DWORD out_cap, DWORD id,
                                     const BYTE *path, DWORD path_len,
                                     const SFTP_ATTRS *attrs,
                                     const BYTE *ext_raw, DWORD ext_raw_len) {
    return encode_str_attrs(out, out_cap, (BYTE)SSH_FXP_SETSTAT, id,
                            path, path_len, attrs, ext_raw, ext_raw_len);
}

WASM_EXPORT LONG sftp_decode_setstat(const BYTE *buf, DWORD buf_len,
                                     SFTP_STR_ATTRS_MSG *out) {
    return decode_str_attrs(buf, buf_len, SSH_FXP_SETSTAT, out);
}

WASM_EXPORT LONG sftp_encode_fsetstat(BYTE *out, DWORD out_cap, DWORD id,
                                      const BYTE *handle, DWORD handle_len,
                                      const SFTP_ATTRS *attrs,
                                      const BYTE *ext_raw, DWORD ext_raw_len) {
    return encode_str_attrs(out, out_cap, (BYTE)SSH_FXP_FSETSTAT, id,
                            handle, handle_len, attrs, ext_raw, ext_raw_len);
}

WASM_EXPORT LONG sftp_decode_fsetstat(const BYTE *buf, DWORD buf_len,
                                      SFTP_STR_ATTRS_MSG *out) {
    return decode_str_attrs(buf, buf_len, SSH_FXP_FSETSTAT, out);
}

/* ---- OPENDIR (11), READDIR (12), REMOVE (13) ---- */

WASM_EXPORT LONG sftp_encode_opendir(BYTE *out, DWORD out_cap, DWORD id,
                                     const BYTE *path, DWORD path_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_OPENDIR, id, path, path_len);
}

WASM_EXPORT LONG sftp_decode_opendir(const BYTE *buf, DWORD buf_len,
                                     SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_OPENDIR, out);
}

WASM_EXPORT LONG sftp_encode_readdir(BYTE *out, DWORD out_cap, DWORD id,
                                     const BYTE *handle, DWORD handle_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_READDIR, id, handle, handle_len);
}

WASM_EXPORT LONG sftp_decode_readdir(const BYTE *buf, DWORD buf_len,
                                     SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_READDIR, out);
}

WASM_EXPORT LONG sftp_encode_remove(BYTE *out, DWORD out_cap, DWORD id,
                                    const BYTE *path, DWORD path_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_REMOVE, id, path, path_len);
}

WASM_EXPORT LONG sftp_decode_remove(const BYTE *buf, DWORD buf_len,
                                    SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_REMOVE, out);
}

/* ---- MKDIR (14) ---- */

WASM_EXPORT LONG sftp_encode_mkdir(BYTE *out, DWORD out_cap, DWORD id,
                                   const BYTE *path, DWORD path_len,
                                   const SFTP_ATTRS *attrs,
                                   const BYTE *ext_raw, DWORD ext_raw_len) {
    return encode_str_attrs(out, out_cap, (BYTE)SSH_FXP_MKDIR, id,
                            path, path_len, attrs, ext_raw, ext_raw_len);
}

WASM_EXPORT LONG sftp_decode_mkdir(const BYTE *buf, DWORD buf_len,
                                   SFTP_STR_ATTRS_MSG *out) {
    return decode_str_attrs(buf, buf_len, SSH_FXP_MKDIR, out);
}

/* ---- RMDIR (15), REALPATH (16) ---- */

WASM_EXPORT LONG sftp_encode_rmdir(BYTE *out, DWORD out_cap, DWORD id,
                                   const BYTE *path, DWORD path_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_RMDIR, id, path, path_len);
}

WASM_EXPORT LONG sftp_decode_rmdir(const BYTE *buf, DWORD buf_len,
                                   SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_RMDIR, out);
}

WASM_EXPORT LONG sftp_encode_realpath(BYTE *out, DWORD out_cap, DWORD id,
                                      const BYTE *path, DWORD path_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_REALPATH, id, path, path_len);
}

WASM_EXPORT LONG sftp_decode_realpath(const BYTE *buf, DWORD buf_len,
                                      SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_REALPATH, out);
}

/* ---- RENAME (18) ---- */

WASM_EXPORT LONG sftp_encode_rename(BYTE *out, DWORD out_cap, DWORD id,
                                    const BYTE *oldpath, DWORD oldpath_len,
                                    const BYTE *newpath, DWORD newpath_len) {
    return encode_two_str(out, out_cap, (BYTE)SSH_FXP_RENAME, id,
                          oldpath, oldpath_len, newpath, newpath_len);
}

WASM_EXPORT LONG sftp_decode_rename(const BYTE *buf, DWORD buf_len,
                                    SFTP_TWO_STR_REQ *out) {
    return decode_two_str(buf, buf_len, SSH_FXP_RENAME, out);
}

/* ---- READLINK (19) ---- */

WASM_EXPORT LONG sftp_encode_readlink(BYTE *out, DWORD out_cap, DWORD id,
                                      const BYTE *path, DWORD path_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_READLINK, id, path, path_len);
}

WASM_EXPORT LONG sftp_decode_readlink(const BYTE *buf, DWORD buf_len,
                                      SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_READLINK, out);
}

/* ---- SYMLINK (20) ---- */

WASM_EXPORT LONG sftp_encode_symlink(BYTE *out, DWORD out_cap, DWORD id,
                                     const BYTE *linkpath, DWORD linkpath_len,
                                     const BYTE *targetpath, DWORD targetpath_len) {
    return encode_two_str(out, out_cap, (BYTE)SSH_FXP_SYMLINK, id,
                          linkpath, linkpath_len, targetpath, targetpath_len);
}

WASM_EXPORT LONG sftp_decode_symlink(const BYTE *buf, DWORD buf_len,
                                     SFTP_TWO_STR_REQ *out) {
    return decode_two_str(buf, buf_len, SSH_FXP_SYMLINK, out);
}

/* ---- STATUS (101) ---- */

WASM_EXPORT LONG sftp_encode_status(BYTE *out, DWORD out_cap, DWORD id,
                                    DWORD status,
                                    const BYTE *msg, DWORD msg_len,
                                    const BYTE *lang, DWORD lang_len) {
    SFTP_WRITER w;
    LONG rc = wr_begin(&w, out, out_cap, (BYTE)SSH_FXP_STATUS);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, id);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, status);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, msg, msg_len);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, lang, lang_len);
    if (rc != SFTP_OK) { return rc; }
    return wr_finish(&w);
}

WASM_EXPORT LONG sftp_decode_status(const BYTE *buf, DWORD buf_len,
                                    SFTP_STATUS_MSG *out) {
    SFTP_FRAME f;
    SFTP_READER r;
    LONG rc;
    if (out == NULL) {
        return SFTP_ERR_INVALID;
    }
    rc = frame_open(buf, buf_len, &f, &r);
    if (rc != SFTP_OK) { return rc; }
    if (f.type != SSH_FXP_STATUS) { return SFTP_ERR_BAD_TYPE; }
    rc = rd_u32(&r, &out->id);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_u32(&r, &out->status);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_string_ref(&r, &out->msg_off, &out->msg_len);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_string_ref(&r, &out->lang_off, &out->lang_len);
    if (rc != SFTP_OK) { return rc; }
    if (r.pos != r.len) { return SFTP_ERR_TRAILING_DATA; }
    return SFTP_OK;
}

/* ---- HANDLE (102) ---- */

WASM_EXPORT LONG sftp_encode_handle(BYTE *out, DWORD out_cap, DWORD id,
                                    const BYTE *handle, DWORD handle_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_HANDLE, id, handle, handle_len);
}

WASM_EXPORT LONG sftp_decode_handle(const BYTE *buf, DWORD buf_len,
                                    SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_HANDLE, out);
}

/* ---- DATA (103) ---- */

WASM_EXPORT LONG sftp_encode_data(BYTE *out, DWORD out_cap, DWORD id,
                                  const BYTE *data, DWORD data_len) {
    return encode_one_str(out, out_cap, (BYTE)SSH_FXP_DATA, id, data, data_len);
}

WASM_EXPORT LONG sftp_decode_data(const BYTE *buf, DWORD buf_len,
                                  SFTP_ONE_STR_MSG *out) {
    return decode_one_str(buf, buf_len, SSH_FXP_DATA, out);
}

/* ---- NAME (104) ---- */

WASM_EXPORT LONG sftp_name_entry_append(BYTE *buf, DWORD buf_cap, DWORD cur_len,
                                        const BYTE *filename, DWORD filename_len,
                                        const BYTE *longname, DWORD longname_len,
                                        const SFTP_ATTRS *attrs,
                                        const BYTE *ext_raw, DWORD ext_raw_len) {
    SFTP_WRITER w;
    LONG rc;
    if (buf == NULL || cur_len > buf_cap) {
        return SFTP_ERR_INVALID;
    }
    w.buf = buf;
    w.cap = buf_cap;
    w.pos = cur_len;
    rc = wr_string(&w, filename, filename_len);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_string(&w, longname, longname_len);
    if (rc != SFTP_OK) { return rc; }
    rc = attrs_encode(&w, attrs, ext_raw, ext_raw_len);
    if (rc != SFTP_OK) { return rc; }
    return (LONG)w.pos;
}

WASM_EXPORT LONG sftp_encode_name(BYTE *out, DWORD out_cap, DWORD id,
                                  DWORD count,
                                  const BYTE *entries_raw, DWORD entries_raw_len) {
    SFTP_WRITER w;
    LONG rc = wr_begin(&w, out, out_cap, (BYTE)SSH_FXP_NAME);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, id);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, count);
    if (rc != SFTP_OK) { return rc; }
    if (entries_raw_len > 0u) {
        rc = wr_bytes(&w, entries_raw, entries_raw_len);
        if (rc != SFTP_OK) { return rc; }
    } else if (count > 0u) {
        return SFTP_ERR_INVALID;
    }
    return wr_finish(&w);
}

WASM_EXPORT LONG sftp_decode_name(const BYTE *buf, DWORD buf_len,
                                  SFTP_NAME_HEADER *out_hdr,
                                  SFTP_NAME_ENTRY *out_entries,
                                  DWORD max_entries) {
    SFTP_FRAME f;
    SFTP_READER r;
    LONG rc;
    DWORD i;
    DWORD entries_off;

    if (out_hdr == NULL) {
        return SFTP_ERR_INVALID;
    }
    rc = frame_open(buf, buf_len, &f, &r);
    if (rc != SFTP_OK) { return rc; }
    if (f.type != SSH_FXP_NAME) { return SFTP_ERR_BAD_TYPE; }
    rc = rd_u32(&r, &out_hdr->id);
    if (rc != SFTP_OK) { return rc; }
    rc = rd_u32(&r, &out_hdr->count);
    if (rc != SFTP_OK) { return rc; }
    if (out_hdr->count > SFTP_MAX_NAME_ENTRIES) {
        return SFTP_ERR_TOO_MANY;
    }

    entries_off = r.pos;
    for (i = 0u; i < out_hdr->count; i++) {
        SFTP_NAME_ENTRY *e = (out_entries != NULL && i < max_entries)
                                 ? &out_entries[i]
                                 : &g_name_entries[i];
        DWORD attrs_start;
        rc = rd_string_ref(&r, &e->filename_off, &e->filename_len);
        if (rc != SFTP_OK) { return rc; }
        rc = rd_string_ref(&r, &e->longname_off, &e->longname_len);
        if (rc != SFTP_OK) { return rc; }
        attrs_start = r.pos;
        rc = attrs_decode(&r, &e->attrs, NULL, g_ext_pairs, SFTP_MAX_EXTENSIONS);
        if (rc != SFTP_OK) { return rc; }
        e->attrs_wire_off = attrs_start;
        e->attrs_wire_len = r.pos - attrs_start;
    }
    if (r.pos != r.len) { return SFTP_ERR_TRAILING_DATA; }
    out_hdr->entries_wire_off = entries_off;
    out_hdr->entries_wire_len = r.pos - entries_off;
    return SFTP_OK;
}

/* ---- ATTRS (105) ---- */

WASM_EXPORT LONG sftp_encode_attrs_pkt(BYTE *out, DWORD out_cap, DWORD id,
                                       const SFTP_ATTRS *attrs,
                                       const BYTE *ext_raw, DWORD ext_raw_len) {
    SFTP_WRITER w;
    LONG rc = wr_begin(&w, out, out_cap, (BYTE)SSH_FXP_ATTRS);
    if (rc != SFTP_OK) { return rc; }
    rc = wr_u32(&w, id);
    if (rc != SFTP_OK) { return rc; }
    rc = attrs_encode(&w, attrs, ext_raw, ext_raw_len);
    if (rc != SFTP_OK) { return rc; }
    return wr_finish(&w);
}

WASM_EXPORT LONG sftp_decode_attrs_pkt(const BYTE *buf, DWORD buf_len,
                                       DWORD *out_id, SFTP_ATTRS *out_attrs) {
    SFTP_FRAME f;
    SFTP_READER r;
    LONG rc;
    if (out_id == NULL || out_attrs == NULL) {
        return SFTP_ERR_INVALID;
    }
    rc = frame_open(buf, buf_len, &f, &r);
    if (rc != SFTP_OK) { return rc; }
    if (f.type != SSH_FXP_ATTRS) { return SFTP_ERR_BAD_TYPE; }
    rc = rd_u32(&r, out_id);
    if (rc != SFTP_OK) { return rc; }
    rc = attrs_decode(&r, out_attrs, NULL, g_ext_pairs, SFTP_MAX_EXTENSIONS);
    if (rc != SFTP_OK) { return rc; }
    if (r.pos != r.len) { return SFTP_ERR_TRAILING_DATA; }
    return SFTP_OK;
}
