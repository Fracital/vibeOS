/*
 * Modern Windows apphelp.dll SDB (Shim Database) binary TAG/TLV parser and
 * builder ported to standalone C for wasm32-freestanding.
 *
 * Origins and specifications:
 *   - Windows NT 5.1 / XPSP1 appcompat headers and sdbapi:
 *       public/internal/windows/inc/shimdb.h
 *       windows/appcompat/sdbapi/read.c
 *   - Binary layout:
 *       12-byte DB_HEADER: dwMajorVersion (2), dwMinorVersion (0),
 *       dwMagic ("sdbf" = 0x66626473 little-endian).
 *       16-bit TAG with type nibble in high 4 bits (TAG_STRIP_TYPE = 0xF000):
 *         TAG_TYPE_NULL      0x1000 (implied size 0)
 *         TAG_TYPE_BYTE      0x2000 (implied size 1)
 *         TAG_TYPE_WORD      0x3000 (implied size 2)
 *         TAG_TYPE_DWORD     0x4000 (implied size 4)
 *         TAG_TYPE_QWORD     0x5000 (implied size 8)
 *         TAG_TYPE_STRINGREF 0x6000 (implied size 4, offset from tiStringTable)
 *         TAG_TYPE_LIST      0x7000 (4-byte DWORD size follows TAG)
 *         TAG_TYPE_STRING    0x8000 (4-byte DWORD size follows TAG, UTF-16LE)
 *         TAG_TYPE_BINARY    0x9000 (4-byte DWORD size follows TAG)
 *   - STRINGREF resolution:
 *       Per sdbapi/read.c, tiWhich = pdb->tiStringTable + srData, where
 *       STRINGREF_NULL == 0 and the first TAG_STRINGTABLE_ITEM starts at
 *       srData == sizeof(TAG) + sizeof(DWORD) == 6.
 *
 * Notes on standalone behavior:
 *   - Static pools only. Zero imports. Zero warnings. Plain ASCII only.
 *   - All reads are unaligned little-endian and strictly bounds-checked.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Win32 / SDB base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint16_t WCHAR;
typedef uint32_t DWORD;
typedef uint64_t ULONGLONG;
typedef WORD     TAG;
typedef DWORD    TAGID;
typedef DWORD    STRINGREF;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- SDB header constants (shimdb.h) ---- */

#define SHIMDB_MAGIC          ((DWORD)0x66626473u) /* 'sdbf' */
#define SHIMDB_MAJOR_VERSION  ((DWORD)2u)
#define SHIMDB_MINOR_VERSION  ((DWORD)0u)
#define DB_HEADER_SIZE        ((DWORD)12u)

#define TAGID_NULL            ((TAGID)0u)
#define TAGID_ROOT            ((TAGID)0u)
#define STRINGREF_NULL        ((STRINGREF)0u)
#define TAG_NULL              ((TAG)0u)
#define TAG_SIZE_UNFINISHED   ((DWORD)0xFFFFFFFFu)

/* ---- Tag type masks (shimdb.h) ---- */

#define TAG_STRIP_TYPE        ((TAG)0xF000u)
#define TAG_TYPE_MASK         TAG_STRIP_TYPE

#define TAG_TYPE_NULL         ((TAG)0x1000u)
#define TAG_TYPE_BYTE         ((TAG)0x2000u)
#define TAG_TYPE_WORD         ((TAG)0x3000u)
#define TAG_TYPE_DWORD        ((TAG)0x4000u)
#define TAG_TYPE_QWORD        ((TAG)0x5000u)
#define TAG_TYPE_STRINGREF    ((TAG)0x6000u)
#define TAG_TYPE_LIST         ((TAG)0x7000u)
#define TAG_TYPE_STRING       ((TAG)0x8000u)
#define TAG_TYPE_BINARY       ((TAG)0x9000u)

#define GETTAGTYPE(t)         ((TAG)((t) & TAG_STRIP_TYPE))

/* ---- Common SDB tags (shimdb.h) ---- */

/* LIST tags */
#define TAG_DATABASE          ((TAG)(0x0001u | TAG_TYPE_LIST))
#define TAG_LIBRARY           ((TAG)(0x0002u | TAG_TYPE_LIST))
#define TAG_INEXCLUDE         ((TAG)(0x0003u | TAG_TYPE_LIST))
#define TAG_SHIM              ((TAG)(0x0004u | TAG_TYPE_LIST))
#define TAG_PATCH             ((TAG)(0x0005u | TAG_TYPE_LIST))
#define TAG_APP               ((TAG)(0x0006u | TAG_TYPE_LIST))
#define TAG_EXE               ((TAG)(0x0007u | TAG_TYPE_LIST))
#define TAG_MATCHING_FILE     ((TAG)(0x0008u | TAG_TYPE_LIST))
#define TAG_SHIM_REF          ((TAG)(0x0009u | TAG_TYPE_LIST))
#define TAG_PATCH_REF         ((TAG)(0x000Au | TAG_TYPE_LIST))
#define TAG_LAYER             ((TAG)(0x000Bu | TAG_TYPE_LIST))
#define TAG_FILE              ((TAG)(0x000Cu | TAG_TYPE_LIST))
#define TAG_APPHELP           ((TAG)(0x000Du | TAG_TYPE_LIST))
#define TAG_LINK              ((TAG)(0x000Eu | TAG_TYPE_LIST))
#define TAG_DATA              ((TAG)(0x000Fu | TAG_TYPE_LIST))
#define TAG_FLAG              ((TAG)(0x0013u | TAG_TYPE_LIST))
#define TAG_FLAG_REF          ((TAG)(0x0015u | TAG_TYPE_LIST))
#define TAG_ACTION            ((TAG)(0x0016u | TAG_TYPE_LIST))
#define TAG_STRINGTABLE       ((TAG)(0x0801u | TAG_TYPE_LIST))
#define TAG_INDEXES           ((TAG)(0x0802u | TAG_TYPE_LIST))
#define TAG_INDEX             ((TAG)(0x0803u | TAG_TYPE_LIST))

/* STRINGREF tags */
#define TAG_NAME              ((TAG)(0x0001u | TAG_TYPE_STRINGREF))
#define TAG_DESCRIPTION       ((TAG)(0x0002u | TAG_TYPE_STRINGREF))
#define TAG_MODULE            ((TAG)(0x0003u | TAG_TYPE_STRINGREF))
#define TAG_API               ((TAG)(0x0004u | TAG_TYPE_STRINGREF))
#define TAG_VENDOR            ((TAG)(0x0005u | TAG_TYPE_STRINGREF))
#define TAG_APP_NAME          ((TAG)(0x0006u | TAG_TYPE_STRINGREF))
#define TAG_COMMAND_LINE      ((TAG)(0x0008u | TAG_TYPE_STRINGREF))
#define TAG_COMPANY_NAME      ((TAG)(0x0009u | TAG_TYPE_STRINGREF))
#define TAG_DLLFILE           ((TAG)(0x000Au | TAG_TYPE_STRINGREF))
#define TAG_WILDCARD_NAME     ((TAG)(0x000Bu | TAG_TYPE_STRINGREF))
#define TAG_COMPILER_VERSION  ((TAG)(0x0022u | TAG_TYPE_STRINGREF))

/* STRING tags */
#define TAG_STRINGTABLE_ITEM  ((TAG)(0x0801u | TAG_TYPE_STRING))

/* DWORD tags */
#define TAG_SIZE              ((TAG)(0x0001u | TAG_TYPE_DWORD))
#define TAG_CHECKSUM          ((TAG)(0x0003u | TAG_TYPE_DWORD))
#define TAG_INDEX_FLAGS       ((TAG)(0x0016u | TAG_TYPE_DWORD))

/* QWORD tags */
#define TAG_TIME              ((TAG)(0x0001u | TAG_TYPE_QWORD))

/* WORD tags */
#define TAG_INDEX_TAG         ((TAG)(0x0802u | TAG_TYPE_WORD))
#define TAG_INDEX_KEY         ((TAG)(0x0803u | TAG_TYPE_WORD))

/* BINARY tags */
#define TAG_EXE_ID            ((TAG)(0x0004u | TAG_TYPE_BINARY))
#define TAG_DATABASE_ID       ((TAG)(0x0007u | TAG_TYPE_BINARY))
#define TAG_INDEX_BITS        ((TAG)(0x0801u | TAG_TYPE_BINARY))

/* ---- Static pools ---- */

#define SDB_MAX_CONTEXTS      8u
#define SDB_MAX_BUFFER_SIZE   65536u
#define SDB_SCRATCH_SIZE      65536u
#define SDB_MAX_LIST_DEPTH    16u

typedef struct SdbContext {
    BOOL         active;
    BOOL         is_write;
    const BYTE  *read_base;
    DWORD        size;
    DWORD        major;
    DWORD        minor;
    TAGID        tiStringTable;
    DWORD        list_stack[SDB_MAX_LIST_DEPTH];
    DWORD        list_depth;
    TAGID        write_stringtable_ti;
    BYTE         buf[SDB_MAX_BUFFER_SIZE];
} SdbContext;

static SdbContext g_dbs[SDB_MAX_CONTEXTS];
static BYTE g_scratch[SDB_SCRATCH_SIZE];

/* ---- Safe little-endian helpers ---- */

INTERNAL WORD rd_u16(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

INTERNAL DWORD rd_u32(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL ULONGLONG rd_u64(const BYTE *p) {
    ULONGLONG lo = (ULONGLONG)rd_u32(p);
    ULONGLONG hi = (ULONGLONG)rd_u32(p + 4u);
    return lo | (hi << 32);
}

INTERNAL void wr_u16(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr_u32(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL void wr_u64(BYTE *p, ULONGLONG v) {
    wr_u32(p, (DWORD)(v & 0xFFFFFFFFu));
    wr_u32(p + 4u, (DWORD)((v >> 32) & 0xFFFFFFFFu));
}

INTERNAL void sdb_zero(void *dst, DWORD len) {
    BYTE *b = (BYTE *)dst;
    DWORD i;
    for (i = 0u; i < len; i++) {
        b[i] = 0u;
    }
}

INTERNAL void sdb_copy(void *dst, const void *src, DWORD len) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    DWORD i;
    for (i = 0u; i < len; i++) {
        d[i] = s[i];
    }
}

INTERNAL WCHAR ascii_lower_w(WCHAR c) {
    if (c >= (WCHAR)'A' && c <= (WCHAR)'Z') {
        return (WCHAR)(c + ((WCHAR)'a' - (WCHAR)'A'));
    }
    return c;
}

INTERNAL BOOL wstr_equal_ci(const WCHAR *a, const WCHAR *b) {
    DWORD i = 0u;
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    for (;;) {
        WCHAR ca = ascii_lower_w(a[i]);
        WCHAR cb = ascii_lower_w(b[i]);
        if (ca != cb) {
            return FALSE;
        }
        if (ca == 0u) {
            return TRUE;
        }
        i++;
    }
}

INTERNAL SdbContext *get_ctx(DWORD pdb) {
    if (pdb == 0u || pdb > SDB_MAX_CONTEXTS) {
        return NULL;
    }
    if (!g_dbs[pdb - 1u].active) {
        return NULL;
    }
    return &g_dbs[pdb - 1u];
}

INTERNAL const BYTE *ctx_base(const SdbContext *ctx) {
    return ctx->is_write ? ctx->buf : ctx->read_base;
}

/*
 * Return header size (2 or 6), data offset, data size, and next sibling
 * offset for the tag at tiWhich. Returns FALSE if out of bounds or invalid.
 */
INTERNAL BOOL parse_tag_at(
    const SdbContext *ctx,
    TAGID tiWhich,
    TAG *out_tag,
    DWORD *out_data_off,
    DWORD *out_data_size,
    DWORD *out_next_off
) {
    const BYTE *base;
    TAG tag;
    TAG type;
    DWORD data_off;
    DWORD data_size;

    if (ctx == NULL || tiWhich < DB_HEADER_SIZE) {
        return FALSE;
    }
    if (tiWhich > ctx->size || (ctx->size - tiWhich) < 2u) {
        return FALSE;
    }

    base = ctx_base(ctx);
    tag = rd_u16(base + tiWhich);
    type = GETTAGTYPE(tag);

    switch (type) {
    case TAG_TYPE_NULL:
        data_off = tiWhich + 2u;
        data_size = 0u;
        break;
    case TAG_TYPE_BYTE:
        data_off = tiWhich + 2u;
        data_size = 1u;
        break;
    case TAG_TYPE_WORD:
        data_off = tiWhich + 2u;
        data_size = 2u;
        break;
    case TAG_TYPE_DWORD:
    case TAG_TYPE_STRINGREF:
        data_off = tiWhich + 2u;
        data_size = 4u;
        break;
    case TAG_TYPE_QWORD:
        data_off = tiWhich + 2u;
        data_size = 8u;
        break;
    case TAG_TYPE_LIST:
    case TAG_TYPE_STRING:
    case TAG_TYPE_BINARY:
        if ((ctx->size - tiWhich) < 6u) {
            return FALSE;
        }
        data_off = tiWhich + 6u;
        data_size = rd_u32(base + tiWhich + 2u);
        if (data_size == TAG_SIZE_UNFINISHED) {
            return FALSE;
        }
        break;
    default:
        return FALSE;
    }

    if (data_off > ctx->size || data_size > (ctx->size - data_off)) {
        return FALSE;
    }

    if (out_tag != NULL) {
        *out_tag = tag;
    }
    if (out_data_off != NULL) {
        *out_data_off = data_off;
    }
    if (out_data_size != NULL) {
        *out_data_size = data_size;
    }
    if (out_next_off != NULL) {
        *out_next_off = data_off + data_size;
    }
    return TRUE;
}

INTERNAL BOOL ensure_space(const SdbContext *ctx, DWORD extra) {
    if (ctx == NULL || !ctx->is_write) {
        return FALSE;
    }
    if (extra > SDB_MAX_BUFFER_SIZE) {
        return FALSE;
    }
    return (ctx->size <= (SDB_MAX_BUFFER_SIZE - extra)) ? TRUE : FALSE;
}

/* ---- Scratch buffer and reset ---- */

WASM_EXPORT BYTE *SdbGetScratchBuffer(void) {
    return g_scratch;
}

WASM_EXPORT DWORD SdbGetScratchCapacity(void) {
    return SDB_SCRATCH_SIZE;
}

WASM_EXPORT void SdbResetAll(void) {
    DWORD i;
    for (i = 0u; i < SDB_MAX_CONTEXTS; i++) {
        g_dbs[i].active = FALSE;
        g_dbs[i].is_write = FALSE;
        g_dbs[i].read_base = NULL;
        g_dbs[i].size = 0u;
        g_dbs[i].major = 0u;
        g_dbs[i].minor = 0u;
        g_dbs[i].tiStringTable = TAGID_NULL;
        g_dbs[i].list_depth = 0u;
        g_dbs[i].write_stringtable_ti = TAGID_NULL;
    }
}

/* ---- Header validation and database lifecycle ---- */

WASM_EXPORT BOOL SdbValidateHeader(const BYTE *buf, DWORD size) {
    DWORD magic;
    DWORD major;
    if (buf == NULL || size < DB_HEADER_SIZE) {
        return FALSE;
    }
    major = rd_u32(buf);
    magic = rd_u32(buf + 8u);
    if (magic != SHIMDB_MAGIC) {
        return FALSE;
    }
    if (major == 0u || major > 3u) {
        return FALSE;
    }
    return TRUE;
}

WASM_EXPORT DWORD SdbGetHeaderMajorVersion(const BYTE *buf, DWORD size) {
    if (buf == NULL || size < DB_HEADER_SIZE) {
        return 0u;
    }
    return rd_u32(buf);
}

WASM_EXPORT DWORD SdbGetHeaderMinorVersion(const BYTE *buf, DWORD size) {
    if (buf == NULL || size < DB_HEADER_SIZE) {
        return 0u;
    }
    return rd_u32(buf + 4u);
}

WASM_EXPORT DWORD SdbGetHeaderMagic(const BYTE *buf, DWORD size) {
    if (buf == NULL || size < DB_HEADER_SIZE) {
        return 0u;
    }
    return rd_u32(buf + 8u);
}

WASM_EXPORT DWORD SdbOpenDatabaseMem(const BYTE *buf, DWORD size) {
    DWORD i;
    if (!SdbValidateHeader(buf, size)) {
        return 0u;
    }
    for (i = 0u; i < SDB_MAX_CONTEXTS; i++) {
        if (!g_dbs[i].active) {
            SdbContext *ctx = &g_dbs[i];
            ctx->active = TRUE;
            ctx->is_write = FALSE;
            ctx->read_base = buf;
            ctx->size = size;
            ctx->major = rd_u32(buf);
            ctx->minor = rd_u32(buf + 4u);
            ctx->tiStringTable = TAGID_NULL;
            ctx->list_depth = 0u;
            ctx->write_stringtable_ti = TAGID_NULL;
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT void SdbCloseDatabase(DWORD pdb) {
    SdbContext *ctx = get_ctx(pdb);
    if (ctx == NULL) {
        return;
    }
    ctx->active = FALSE;
    ctx->is_write = FALSE;
    ctx->read_base = NULL;
    ctx->size = 0u;
    ctx->tiStringTable = TAGID_NULL;
    ctx->list_depth = 0u;
    ctx->write_stringtable_ti = TAGID_NULL;
}

WASM_EXPORT DWORD SdbGetDatabaseSize(DWORD pdb) {
    SdbContext *ctx = get_ctx(pdb);
    if (ctx == NULL) {
        return 0u;
    }
    return ctx->size;
}

WASM_EXPORT const BYTE *SdbGetDatabaseBuffer(DWORD pdb) {
    SdbContext *ctx = get_ctx(pdb);
    if (ctx == NULL) {
        return NULL;
    }
    return ctx_base(ctx);
}

/* ---- Tag inspection ---- */

WASM_EXPORT TAG SdbGetTagType(TAG tag) {
    return GETTAGTYPE(tag);
}

WASM_EXPORT TAG SdbGetTagFromTagID(DWORD pdb, TAGID tiWhich) {
    SdbContext *ctx = get_ctx(pdb);
    TAG tag;
    if (!parse_tag_at(ctx, tiWhich, &tag, NULL, NULL, NULL)) {
        return TAG_NULL;
    }
    return tag;
}

WASM_EXPORT DWORD SdbGetTagDataSize(DWORD pdb, TAGID tiWhich) {
    SdbContext *ctx = get_ctx(pdb);
    DWORD data_size;
    if (!parse_tag_at(ctx, tiWhich, NULL, NULL, &data_size, NULL)) {
        return 0u;
    }
    return data_size;
}

WASM_EXPORT DWORD SdbGetTagDataOffset(DWORD pdb, TAGID tiWhich) {
    SdbContext *ctx = get_ctx(pdb);
    DWORD data_off;
    if (!parse_tag_at(ctx, tiWhich, NULL, &data_off, NULL, NULL)) {
        return 0u;
    }
    return data_off;
}

WASM_EXPORT const BYTE *SdbGetTagDataPtr(DWORD pdb, TAGID tiWhich) {
    SdbContext *ctx = get_ctx(pdb);
    DWORD data_off;
    if (!parse_tag_at(ctx, tiWhich, NULL, &data_off, NULL, NULL)) {
        return NULL;
    }
    return ctx_base(ctx) + data_off;
}

/* ---- Tree and sibling walking ---- */

INTERNAL BOOL get_parent_bounds(
    const SdbContext *ctx,
    TAGID tiParent,
    DWORD *out_start,
    DWORD *out_end
) {
    TAG tag;
    DWORD data_off;
    DWORD data_size;

    if (ctx == NULL) {
        return FALSE;
    }
    if (tiParent == TAGID_ROOT) {
        *out_start = DB_HEADER_SIZE;
        *out_end = ctx->size;
        return (*out_end >= *out_start) ? TRUE : FALSE;
    }
    if (!parse_tag_at(ctx, tiParent, &tag, &data_off, &data_size, NULL)) {
        return FALSE;
    }
    if (GETTAGTYPE(tag) != TAG_TYPE_LIST) {
        return FALSE;
    }
    *out_start = data_off;
    *out_end = data_off + data_size;
    return TRUE;
}

WASM_EXPORT TAGID SdbGetFirstChild(DWORD pdb, TAGID tiParent) {
    SdbContext *ctx = get_ctx(pdb);
    DWORD start;
    DWORD end;
    if (!get_parent_bounds(ctx, tiParent, &start, &end)) {
        return TAGID_NULL;
    }
    if (start >= end) {
        return TAGID_NULL;
    }
    if (!parse_tag_at(ctx, start, NULL, NULL, NULL, NULL)) {
        return TAGID_NULL;
    }
    return start;
}

WASM_EXPORT TAGID SdbGetNextChild(DWORD pdb, TAGID tiParent, TAGID tiPrev) {
    SdbContext *ctx = get_ctx(pdb);
    DWORD start;
    DWORD end;
    DWORD next_off;

    if (!get_parent_bounds(ctx, tiParent, &start, &end)) {
        return TAGID_NULL;
    }
    if (tiPrev < start || tiPrev >= end) {
        return TAGID_NULL;
    }
    if (!parse_tag_at(ctx, tiPrev, NULL, NULL, NULL, &next_off)) {
        return TAGID_NULL;
    }
    if (next_off >= end) {
        return TAGID_NULL;
    }
    if (!parse_tag_at(ctx, next_off, NULL, NULL, NULL, NULL)) {
        return TAGID_NULL;
    }
    return next_off;
}

WASM_EXPORT TAGID SdbFindFirstTag(DWORD pdb, TAGID tiParent, TAG tTag) {
    TAGID tiChild = SdbGetFirstChild(pdb, tiParent);
    while (tiChild != TAGID_NULL) {
        if (SdbGetTagFromTagID(pdb, tiChild) == tTag) {
            return tiChild;
        }
        tiChild = SdbGetNextChild(pdb, tiParent, tiChild);
    }
    return TAGID_NULL;
}

WASM_EXPORT TAGID SdbFindNextTag(DWORD pdb, TAGID tiParent, TAGID tiPrev) {
    TAG tTarget;
    TAGID tiChild;

    if (tiPrev == TAGID_NULL) {
        return TAGID_NULL;
    }
    tTarget = SdbGetTagFromTagID(pdb, tiPrev);
    if (tTarget == TAG_NULL) {
        return TAGID_NULL;
    }

    tiChild = SdbGetNextChild(pdb, tiParent, tiPrev);
    while (tiChild != TAGID_NULL) {
        if (SdbGetTagFromTagID(pdb, tiChild) == tTarget) {
            return tiChild;
        }
        tiChild = SdbGetNextChild(pdb, tiParent, tiChild);
    }
    return TAGID_NULL;
}

WASM_EXPORT TAGID SdbGetNextTag(DWORD pdb, TAGID tiParent, TAGID tiPrev) {
    return SdbFindNextTag(pdb, tiParent, tiPrev);
}

WASM_EXPORT TAGID SdbGetStringTableTagId(DWORD pdb) {
    SdbContext *ctx = get_ctx(pdb);
    if (ctx == NULL) {
        return TAGID_NULL;
    }
    if (ctx->tiStringTable == TAGID_NULL) {
        ctx->tiStringTable = SdbFindFirstTag(pdb, TAGID_ROOT, TAG_STRINGTABLE);
    }
    return ctx->tiStringTable;
}

/* ---- Typed tag readers ---- */

WASM_EXPORT BYTE SdbReadBYTETag(DWORD pdb, TAGID tiWhich, BYTE bDefault) {
    SdbContext *ctx = get_ctx(pdb);
    TAG tag;
    DWORD data_off;
    DWORD data_size;

    if (!parse_tag_at(ctx, tiWhich, &tag, &data_off, &data_size, NULL)) {
        return bDefault;
    }
    if (GETTAGTYPE(tag) != TAG_TYPE_BYTE || data_size < 1u) {
        return bDefault;
    }
    return ctx_base(ctx)[data_off];
}

WASM_EXPORT WORD SdbReadWORDTag(DWORD pdb, TAGID tiWhich, WORD wDefault) {
    SdbContext *ctx = get_ctx(pdb);
    TAG tag;
    DWORD data_off;
    DWORD data_size;

    if (!parse_tag_at(ctx, tiWhich, &tag, &data_off, &data_size, NULL)) {
        return wDefault;
    }
    if (GETTAGTYPE(tag) != TAG_TYPE_WORD || data_size < 2u) {
        return wDefault;
    }
    return rd_u16(ctx_base(ctx) + data_off);
}

WASM_EXPORT DWORD SdbReadDWORDTag(DWORD pdb, TAGID tiWhich, DWORD dwDefault) {
    SdbContext *ctx = get_ctx(pdb);
    TAG tag;
    DWORD data_off;
    DWORD data_size;

    if (!parse_tag_at(ctx, tiWhich, &tag, &data_off, &data_size, NULL)) {
        return dwDefault;
    }
    if (GETTAGTYPE(tag) != TAG_TYPE_DWORD || data_size < 4u) {
        return dwDefault;
    }
    return rd_u32(ctx_base(ctx) + data_off);
}

WASM_EXPORT ULONGLONG SdbReadQWORDTag(DWORD pdb, TAGID tiWhich, ULONGLONG ullDefault) {
    SdbContext *ctx = get_ctx(pdb);
    TAG tag;
    DWORD data_off;
    DWORD data_size;

    if (!parse_tag_at(ctx, tiWhich, &tag, &data_off, &data_size, NULL)) {
        return ullDefault;
    }
    if (GETTAGTYPE(tag) != TAG_TYPE_QWORD || data_size < 8u) {
        return ullDefault;
    }
    return rd_u64(ctx_base(ctx) + data_off);
}

WASM_EXPORT BOOL SdbReadBinaryTag(DWORD pdb, TAGID tiWhich, BYTE *pBuffer, DWORD dwSize) {
    SdbContext *ctx = get_ctx(pdb);
    TAG tag;
    DWORD data_off;
    DWORD data_size;

    if (pBuffer == NULL) {
        return FALSE;
    }
    if (!parse_tag_at(ctx, tiWhich, &tag, &data_off, &data_size, NULL)) {
        return FALSE;
    }
    if (GETTAGTYPE(tag) != TAG_TYPE_BINARY || dwSize < data_size) {
        return FALSE;
    }
    sdb_copy(pBuffer, ctx_base(ctx) + data_off, data_size);
    return TRUE;
}

WASM_EXPORT STRINGREF SdbReadStringRef(DWORD pdb, TAGID tiWhich) {
    SdbContext *ctx = get_ctx(pdb);
    TAG tag;
    DWORD data_off;
    DWORD data_size;

    if (!parse_tag_at(ctx, tiWhich, &tag, &data_off, &data_size, NULL)) {
        return STRINGREF_NULL;
    }
    if (GETTAGTYPE(tag) != TAG_TYPE_STRINGREF || data_size < 4u) {
        return STRINGREF_NULL;
    }
    return rd_u32(ctx_base(ctx) + data_off);
}

INTERNAL const WCHAR *read_string_direct_ptr(const SdbContext *ctx, TAGID tiWhich, DWORD *out_cch) {
    TAG tag;
    DWORD data_off;
    DWORD data_size;
    DWORD cch;
    const BYTE *p;

    if (!parse_tag_at(ctx, tiWhich, &tag, &data_off, &data_size, NULL)) {
        return NULL;
    }
    if (GETTAGTYPE(tag) != TAG_TYPE_STRING || data_size < 2u || (data_size & 1u) != 0u) {
        return NULL;
    }
    p = ctx_base(ctx) + data_off;
    cch = data_size / 2u;
    if (rd_u16(p + (cch - 1u) * 2u) != 0u) {
        return NULL;
    }
    if (out_cch != NULL) {
        *out_cch = cch;
    }
    return (const WCHAR *)p;
}

WASM_EXPORT const WCHAR *SdbResolveStringRef(DWORD pdb, STRINGREF srData) {
    SdbContext *ctx = get_ctx(pdb);
    TAGID tiStringTable;
    DWORD st_end;
    DWORD st_start;
    TAGID tiItem;

    if (ctx == NULL || srData == STRINGREF_NULL) {
        return NULL;
    }
    tiStringTable = SdbGetStringTableTagId(pdb);
    if (tiStringTable == TAGID_NULL) {
        return NULL;
    }
    if (!get_parent_bounds(ctx, tiStringTable, &st_start, &st_end)) {
        return NULL;
    }
    if (srData > (ctx->size - tiStringTable)) {
        return NULL;
    }
    tiItem = tiStringTable + srData;
    if (tiItem < st_start || tiItem >= st_end) {
        return NULL;
    }
    return read_string_direct_ptr(ctx, tiItem, NULL);
}

WASM_EXPORT const WCHAR *SdbGetStringTagPtr(DWORD pdb, TAGID tiWhich) {
    SdbContext *ctx = get_ctx(pdb);
    TAG tag;
    TAG type;

    if (!parse_tag_at(ctx, tiWhich, &tag, NULL, NULL, NULL)) {
        return NULL;
    }
    type = GETTAGTYPE(tag);
    if (type == TAG_TYPE_STRING) {
        return read_string_direct_ptr(ctx, tiWhich, NULL);
    }
    if (type == TAG_TYPE_STRINGREF) {
        STRINGREF sr = SdbReadStringRef(pdb, tiWhich);
        return SdbResolveStringRef(pdb, sr);
    }
    return NULL;
}

WASM_EXPORT BOOL SdbReadStringTag(DWORD pdb, TAGID tiWhich, WCHAR *pwszBuffer, DWORD cchBuffer) {
    const WCHAR *src;
    DWORD i = 0u;

    if (pwszBuffer == NULL || cchBuffer == 0u) {
        return FALSE;
    }
    src = SdbGetStringTagPtr(pdb, tiWhich);
    if (src == NULL) {
        return FALSE;
    }
    while (i + 1u < cchBuffer) {
        WCHAR ch = src[i];
        pwszBuffer[i] = ch;
        if (ch == 0u) {
            return TRUE;
        }
        i++;
    }
    pwszBuffer[cchBuffer - 1u] = 0u;
    return (src[i] == 0u) ? TRUE : FALSE;
}

WASM_EXPORT DWORD SdbReadStringTagAscii(DWORD pdb, TAGID tiWhich, char *pszBuffer, DWORD cchBuffer) {
    const WCHAR *src;
    DWORD i = 0u;

    if (pszBuffer == NULL || cchBuffer == 0u) {
        return 0u;
    }
    src = SdbGetStringTagPtr(pdb, tiWhich);
    if (src == NULL) {
        pszBuffer[0] = '\0';
        return 0u;
    }
    while (i + 1u < cchBuffer) {
        WCHAR ch = src[i];
        if (ch == 0u) {
            break;
        }
        pszBuffer[i] = (ch < 0x80u) ? (char)ch : '?';
        i++;
    }
    pszBuffer[i] = '\0';
    return i;
}

WASM_EXPORT TAGID SdbFindFirstNamedTag(
    DWORD pdb,
    TAGID tiParent,
    TAG tTag,
    TAG tNameTag,
    const WCHAR *pwszName
) {
    TAGID tiChild;
    if (pwszName == NULL) {
        return TAGID_NULL;
    }
    tiChild = SdbFindFirstTag(pdb, tiParent, tTag);
    while (tiChild != TAGID_NULL) {
        TAGID tiName = SdbFindFirstTag(pdb, tiChild, tNameTag);
        if (tiName != TAGID_NULL) {
            const WCHAR *wsz = SdbGetStringTagPtr(pdb, tiName);
            if (wsz != NULL && wstr_equal_ci(wsz, pwszName)) {
                return tiChild;
            }
        }
        tiChild = SdbFindNextTag(pdb, tiParent, tiChild);
    }
    return TAGID_NULL;
}

WASM_EXPORT TAGID SdbFindFirstStringIndexedTag(
    DWORD pdb,
    TAG tTag,
    TAG tKey,
    const WCHAR *pwszKey
) {
    TAGID tiDb = SdbFindFirstTag(pdb, TAGID_ROOT, TAG_DATABASE);
    TAGID tiFound;
    if (pwszKey == NULL) {
        return TAGID_NULL;
    }
    if (tiDb != TAGID_NULL) {
        tiFound = SdbFindFirstNamedTag(pdb, tiDb, tTag, tKey, pwszKey);
        if (tiFound != TAGID_NULL) {
            return tiFound;
        }
        {
            TAGID tiLib = SdbFindFirstTag(pdb, tiDb, TAG_LIBRARY);
            if (tiLib != TAGID_NULL) {
                return SdbFindFirstNamedTag(pdb, tiLib, tTag, tKey, pwszKey);
            }
        }
    }
    return SdbFindFirstNamedTag(pdb, TAGID_ROOT, tTag, tKey, pwszKey);
}

/* ---- SDB builder ---- */

WASM_EXPORT DWORD SdbCreateDatabase(void) {
    DWORD i;
    for (i = 0u; i < SDB_MAX_CONTEXTS; i++) {
        if (!g_dbs[i].active) {
            SdbContext *ctx = &g_dbs[i];
            sdb_zero(ctx, (DWORD)sizeof(*ctx));
            ctx->active = TRUE;
            ctx->is_write = TRUE;
            ctx->major = SHIMDB_MAJOR_VERSION;
            ctx->minor = SHIMDB_MINOR_VERSION;
            ctx->size = DB_HEADER_SIZE;
            wr_u32(ctx->buf, SHIMDB_MAJOR_VERSION);
            wr_u32(ctx->buf + 4u, SHIMDB_MINOR_VERSION);
            wr_u32(ctx->buf + 8u, SHIMDB_MAGIC);
            return i + 1u;
        }
    }
    return 0u;
}

WASM_EXPORT TAGID SdbBeginWriteListTag(DWORD pdb, TAG tTag) {
    SdbContext *ctx = get_ctx(pdb);
    TAGID tiList;

    if (GETTAGTYPE(tTag) != TAG_TYPE_LIST) {
        return TAGID_NULL;
    }
    if (!ensure_space(ctx, 6u) || ctx->list_depth >= SDB_MAX_LIST_DEPTH) {
        return TAGID_NULL;
    }
    tiList = ctx->size;
    wr_u16(ctx->buf + ctx->size, tTag);
    wr_u32(ctx->buf + ctx->size + 2u, TAG_SIZE_UNFINISHED);
    ctx->size += 6u;
    ctx->list_stack[ctx->list_depth++] = tiList;
    return tiList;
}

WASM_EXPORT BOOL SdbEndWriteListTag(DWORD pdb, TAGID tiList) {
    SdbContext *ctx = get_ctx(pdb);
    DWORD list_size;

    if (ctx == NULL || !ctx->is_write || ctx->list_depth == 0u) {
        return FALSE;
    }
    if (ctx->list_stack[ctx->list_depth - 1u] != tiList) {
        return FALSE;
    }
    if (tiList < DB_HEADER_SIZE || tiList + 6u > ctx->size) {
        return FALSE;
    }
    list_size = ctx->size - (tiList + 6u);
    wr_u32(ctx->buf + tiList + 2u, list_size);
    ctx->list_depth--;
    return TRUE;
}

WASM_EXPORT DWORD SdbCloseDatabaseWrite(DWORD pdb) {
    SdbContext *ctx = get_ctx(pdb);
    if (ctx == NULL || !ctx->is_write) {
        return 0u;
    }
    while (ctx->list_depth > 0u) {
        TAGID tiList = ctx->list_stack[ctx->list_depth - 1u];
        SdbEndWriteListTag(pdb, tiList);
    }
    return ctx->size;
}

WASM_EXPORT BOOL SdbWriteNULLTag(DWORD pdb, TAG tTag) {
    SdbContext *ctx = get_ctx(pdb);
    if (GETTAGTYPE(tTag) != TAG_TYPE_NULL || !ensure_space(ctx, 2u)) {
        return FALSE;
    }
    wr_u16(ctx->buf + ctx->size, tTag);
    ctx->size += 2u;
    return TRUE;
}

WASM_EXPORT BOOL SdbWriteBYTETag(DWORD pdb, TAG tTag, BYTE bData) {
    SdbContext *ctx = get_ctx(pdb);
    if (GETTAGTYPE(tTag) != TAG_TYPE_BYTE || !ensure_space(ctx, 3u)) {
        return FALSE;
    }
    wr_u16(ctx->buf + ctx->size, tTag);
    ctx->buf[ctx->size + 2u] = bData;
    ctx->size += 3u;
    return TRUE;
}

WASM_EXPORT BOOL SdbWriteWORDTag(DWORD pdb, TAG tTag, WORD wData) {
    SdbContext *ctx = get_ctx(pdb);
    if (GETTAGTYPE(tTag) != TAG_TYPE_WORD || !ensure_space(ctx, 4u)) {
        return FALSE;
    }
    wr_u16(ctx->buf + ctx->size, tTag);
    wr_u16(ctx->buf + ctx->size + 2u, wData);
    ctx->size += 4u;
    return TRUE;
}

WASM_EXPORT BOOL SdbWriteDWORDTag(DWORD pdb, TAG tTag, DWORD dwData) {
    SdbContext *ctx = get_ctx(pdb);
    if (GETTAGTYPE(tTag) != TAG_TYPE_DWORD || !ensure_space(ctx, 6u)) {
        return FALSE;
    }
    wr_u16(ctx->buf + ctx->size, tTag);
    wr_u32(ctx->buf + ctx->size + 2u, dwData);
    ctx->size += 6u;
    return TRUE;
}

WASM_EXPORT BOOL SdbWriteQWORDTag(DWORD pdb, TAG tTag, ULONGLONG ullData) {
    SdbContext *ctx = get_ctx(pdb);
    if (GETTAGTYPE(tTag) != TAG_TYPE_QWORD || !ensure_space(ctx, 10u)) {
        return FALSE;
    }
    wr_u16(ctx->buf + ctx->size, tTag);
    wr_u64(ctx->buf + ctx->size + 2u, ullData);
    ctx->size += 10u;
    return TRUE;
}

WASM_EXPORT BOOL SdbWriteBinaryTag(DWORD pdb, TAG tTag, const BYTE *pBuffer, DWORD dwSize) {
    SdbContext *ctx = get_ctx(pdb);
    if (GETTAGTYPE(tTag) != TAG_TYPE_BINARY) {
        return FALSE;
    }
    if (dwSize > 0u && pBuffer == NULL) {
        return FALSE;
    }
    if (dwSize > (SDB_MAX_BUFFER_SIZE - 6u) || !ensure_space(ctx, 6u + dwSize)) {
        return FALSE;
    }
    wr_u16(ctx->buf + ctx->size, tTag);
    wr_u32(ctx->buf + ctx->size + 2u, dwSize);
    if (dwSize > 0u) {
        sdb_copy(ctx->buf + ctx->size + 6u, pBuffer, dwSize);
    }
    ctx->size += 6u + dwSize;
    return TRUE;
}

WASM_EXPORT TAGID SdbWriteStringTagDirect(DWORD pdb, TAG tTag, const WCHAR *pwszData) {
    SdbContext *ctx = get_ctx(pdb);
    DWORD len = 0u;
    DWORD byte_size;
    TAGID tiStr;
    DWORD i;

    if (GETTAGTYPE(tTag) != TAG_TYPE_STRING || pwszData == NULL) {
        return TAGID_NULL;
    }
    while (pwszData[len] != 0u) {
        len++;
        if (len > (SDB_MAX_BUFFER_SIZE / 2u)) {
            return TAGID_NULL;
        }
    }
    byte_size = (len + 1u) * 2u;
    if (byte_size > (SDB_MAX_BUFFER_SIZE - 6u) || !ensure_space(ctx, 6u + byte_size)) {
        return TAGID_NULL;
    }
    tiStr = ctx->size;
    wr_u16(ctx->buf + ctx->size, tTag);
    wr_u32(ctx->buf + ctx->size + 2u, byte_size);
    for (i = 0u; i <= len; i++) {
        wr_u16(ctx->buf + ctx->size + 6u + i * 2u, pwszData[i]);
    }
    ctx->size += 6u + byte_size;
    return tiStr;
}

WASM_EXPORT TAGID SdbWriteStringTagAscii(DWORD pdb, TAG tTag, const char *pszData) {
    SdbContext *ctx = get_ctx(pdb);
    DWORD len = 0u;
    DWORD byte_size;
    TAGID tiStr;
    DWORD i;

    if (GETTAGTYPE(tTag) != TAG_TYPE_STRING || pszData == NULL) {
        return TAGID_NULL;
    }
    while (pszData[len] != '\0') {
        len++;
        if (len > (SDB_MAX_BUFFER_SIZE / 2u)) {
            return TAGID_NULL;
        }
    }
    byte_size = (len + 1u) * 2u;
    if (byte_size > (SDB_MAX_BUFFER_SIZE - 6u) || !ensure_space(ctx, 6u + byte_size)) {
        return TAGID_NULL;
    }
    tiStr = ctx->size;
    wr_u16(ctx->buf + ctx->size, tTag);
    wr_u32(ctx->buf + ctx->size + 2u, byte_size);
    for (i = 0u; i <= len; i++) {
        wr_u16(ctx->buf + ctx->size + 6u + i * 2u, (WORD)(BYTE)pszData[i]);
    }
    ctx->size += 6u + byte_size;
    return tiStr;
}

WASM_EXPORT BOOL SdbWriteStringRefTag(DWORD pdb, TAG tTag, STRINGREF srData) {
    SdbContext *ctx = get_ctx(pdb);
    if (GETTAGTYPE(tTag) != TAG_TYPE_STRINGREF || !ensure_space(ctx, 6u)) {
        return FALSE;
    }
    wr_u16(ctx->buf + ctx->size, tTag);
    wr_u32(ctx->buf + ctx->size + 2u, srData);
    ctx->size += 6u;
    return TRUE;
}

WASM_EXPORT TAGID SdbBuildStringTableBegin(DWORD pdb) {
    SdbContext *ctx = get_ctx(pdb);
    TAGID tiSt = SdbBeginWriteListTag(pdb, TAG_STRINGTABLE);
    if (tiSt != TAGID_NULL && ctx != NULL) {
        ctx->write_stringtable_ti = tiSt;
        ctx->tiStringTable = tiSt;
    }
    return tiSt;
}

WASM_EXPORT STRINGREF SdbBuildStringTableAddAscii(DWORD pdb, const char *pszData) {
    SdbContext *ctx = get_ctx(pdb);
    TAGID tiItem;
    if (ctx == NULL || ctx->write_stringtable_ti == TAGID_NULL) {
        return STRINGREF_NULL;
    }
    tiItem = SdbWriteStringTagAscii(pdb, TAG_STRINGTABLE_ITEM, pszData);
    if (tiItem == TAGID_NULL) {
        return STRINGREF_NULL;
    }
    return tiItem - ctx->write_stringtable_ti;
}

WASM_EXPORT BOOL SdbBuildStringTableEnd(DWORD pdb) {
    SdbContext *ctx = get_ctx(pdb);
    if (ctx == NULL || ctx->write_stringtable_ti == TAGID_NULL) {
        return FALSE;
    }
    if (!SdbEndWriteListTag(pdb, ctx->write_stringtable_ti)) {
        return FALSE;
    }
    ctx->write_stringtable_ti = TAGID_NULL;
    return TRUE;
}
