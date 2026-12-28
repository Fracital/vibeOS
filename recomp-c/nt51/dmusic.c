/*
 * NT 5.1 (Windows XP) dmusic.dll core routines ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/dls1.h:
 *       FOURCC_DLS, FOURCC_DLID, FOURCC_COLH, FOURCC_WVPL, FOURCC_PTBL,
 *       FOURCC_PATH, FOURCC_wave, FOURCC_LINS, FOURCC_INS, FOURCC_INSH,
 *       FOURCC_LRGN, FOURCC_RGN, FOURCC_RGNH, FOURCC_LART, FOURCC_ART1,
 *       FOURCC_WLNK, FOURCC_WSMP, FOURCC_VERS, DLSHEADER, INSTHEADER,
 *       RGNHEADER, WSMPL, WLOOP
 *   - public/sdk/inc/dmusici.h, dmerror.h, dmusicf.h:
 *       DMUS_PPQ (768), DMUS_TEMPO_MIN (1), DMUS_TEMPO_MAX (1000),
 *       DMUS_E_* HRESULT codes, DMUS_FOURCC_* definitions
 *   - multimedia/directx/dmusic/dmusic/dlsstrm.h, dlsstrm.cpp:
 *       RIFF_ALIGN, RIFFIO chunk stack, CRiffParser (EnterList, LeaveList,
 *       NextChunk, MoreChunks, EnterChunk, LeaveChunk, Read, Skip)
 *   - multimedia/directx/dmusic/dmime/midifile.cpp:
 *       MIDI status constants, GetVarLength (VLQ with 4-byte overflow guard),
 *       ConvertTime (PPQN -> DMUS_PPQ), MThd/MTrk and RIFF RMID header parser,
 *       ReadEvent (channel, running status, meta 0x51/0x58/0x2F, SysEx F0/F7),
 *       NOTEON velocity 0 -> NOTEOFF normalization
 *   - multimedia/directx/dmusic/dmime/dmperf.cpp:
 *       MusicToReferenceTime and ReferenceToMusicTime (100ns units, 600000000)
 *   - multimedia/directx/dmusic/dmime/tempotrk.cpp:
 *       CTempoTrack sorted tempo map lookup and piecewise time integration
 *
 * Zero imports, static pools, freestanding C, plain ASCII only.
 * Any 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / DirectMusic base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int32_t  LONG;
typedef uint32_t ULONG;
typedef int32_t  HRESULT;
typedef int32_t  MUSIC_TIME;
typedef int64_t  REFERENCE_TIME;
typedef DWORD    FOURCC;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Return codes (public/sdk/inc/dmerror.h) ---- */

#define FACILITY_DIRECTMUSIC            0x878u
#define DMUS_ERRBASE                    0x1000u
#define MAKE_HRESULT(sev,fac,code)      ((HRESULT)(((DWORD)(sev)<<31)|((DWORD)(fac)<<16)|(DWORD)(code)))
#define MAKE_DMHRESULTERROR(code)       MAKE_HRESULT(1, FACILITY_DIRECTMUSIC, (DMUS_ERRBASE + (code)))

#define S_OK                            ((HRESULT)0x00000000)
#define E_FAIL                          ((HRESULT)0x80004005u)
#define E_INVALIDARG                    ((HRESULT)0x80070057u)
#define E_OUTOFMEMORY                   ((HRESULT)0x8007000Eu)

#define DMUS_E_NOTADLSCOL               MAKE_DMHRESULTERROR(0x0108u)
#define DMUS_E_INVALIDOFFSET            MAKE_DMHRESULTERROR(0x0109u)
#define DMUS_E_INVALIDPOS               MAKE_DMHRESULTERROR(0x0113u)
#define DMUS_E_CHUNKNOTFOUND            MAKE_DMHRESULTERROR(0x0117u)
#define DMUS_E_CANNOTREAD               MAKE_DMHRESULTERROR(0x0133u)
#define DMUS_E_DESCEND_CHUNK_FAIL       MAKE_DMHRESULTERROR(0x0210u)

/* ---- DirectMusic constants (public/sdk/inc/dmusici.h) ---- */

#define DMUS_PPQ                        768u
#define DMUS_TEMPO_MIN                  1.0
#define DMUS_TEMPO_MAX                  1000.0
#define DMUS_DEFAULT_TEMPO              120.0
#define DMUS_REF_PER_MINUTE             600000000LL
#define DMUS_US_PER_MINUTE              60000000.0

/* ---- FOURCC helpers (public/sdk/inc/mmsystem.h, dls1.h, dmusicf.h) ---- */

#define MAKE_FOURCC(a,b,c,d) \
    ((FOURCC)(BYTE)(a) | ((FOURCC)(BYTE)(b) << 8) | \
     ((FOURCC)(BYTE)(c) << 16) | ((FOURCC)(BYTE)(d) << 24))

#define FOURCC_RIFF     MAKE_FOURCC('R','I','F','F')
#define FOURCC_LIST     MAKE_FOURCC('L','I','S','T')
#define FOURCC_DLS      MAKE_FOURCC('D','L','S',' ')
#define FOURCC_RMID     MAKE_FOURCC('R','M','I','D')
#define FOURCC_SNG      MAKE_FOURCC('s','n','g',' ')
#define FOURCC_WAVE     MAKE_FOURCC('W','A','V','E')
#define FOURCC_wave     MAKE_FOURCC('w','a','v','e')
#define FOURCC_DMST     MAKE_FOURCC('D','M','S','T')
#define FOURCC_DMSG     MAKE_FOURCC('D','M','S','G')
#define FOURCC_DATA     MAKE_FOURCC('d','a','t','a')
#define FOURCC_INFO     MAKE_FOURCC('I','N','F','O')
#define FOURCC_DLID     MAKE_FOURCC('d','l','i','d')
#define FOURCC_COLH     MAKE_FOURCC('c','o','l','h')
#define FOURCC_WVPL     MAKE_FOURCC('w','v','p','l')
#define FOURCC_PTBL     MAKE_FOURCC('p','t','b','l')
#define FOURCC_PATH     MAKE_FOURCC('p','a','t','h')
#define FOURCC_LINS     MAKE_FOURCC('l','i','n','s')
#define FOURCC_INS      MAKE_FOURCC('i','n','s',' ')
#define FOURCC_INSH     MAKE_FOURCC('i','n','s','h')
#define FOURCC_LRGN     MAKE_FOURCC('l','r','g','n')
#define FOURCC_RGN      MAKE_FOURCC('r','g','n',' ')
#define FOURCC_RGNH     MAKE_FOURCC('r','g','n','h')
#define FOURCC_LART     MAKE_FOURCC('l','a','r','t')
#define FOURCC_ART1     MAKE_FOURCC('a','r','t','1')
#define FOURCC_WLNK     MAKE_FOURCC('w','l','n','k')
#define FOURCC_WSMP     MAKE_FOURCC('w','s','m','p')
#define FOURCC_VERS     MAKE_FOURCC('v','e','r','s')

/* Big-endian SMF FOURCCs */
#define SMF_MTHD_BE     0x4D546864u /* "MThd" */
#define SMF_MTRK_BE     0x4D54726Bu /* "MTrk" */

/* ---- MIDI status constants (dmime/midifile.cpp) ---- */

#define MIDI_NOTEOFF    0x80u
#define MIDI_NOTEON     0x90u
#define MIDI_PTOUCH     0xA0u
#define MIDI_CCHANGE    0xB0u
#define MIDI_PCHANGE    0xC0u
#define MIDI_MTOUCH     0xD0u
#define MIDI_PBEND      0xE0u
#define MIDI_SYSEX      0xF0u
#define MIDI_MTC        0xF1u
#define MIDI_SONGPP     0xF2u
#define MIDI_SONGS      0xF3u
#define MIDI_EOX        0xF7u
#define MIDI_CLOCK      0xF8u
#define MIDI_META       0xFFu

#define MIDI_META_TEMPO     0x51u
#define MIDI_META_TIMESIG   0x58u
#define MIDI_META_EOT       0x2Fu

/* Decoded event kinds for MIDI reader */
#define DMUS_EVT_NONE       0u
#define DMUS_EVT_CHANNEL    1u
#define DMUS_EVT_SYSEX      2u
#define DMUS_EVT_META       3u
#define DMUS_EVT_REALTIME   4u

/* ---- Unaligned little-endian and big-endian read helpers ---- */

static WORD dm_read_u16_le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

static int16_t dm_read_i16_le(const BYTE *p) {
    return (int16_t)dm_read_u16_le(p);
}

static DWORD dm_read_u32_le(const BYTE *p) {
    return ((DWORD)p[0]) |
           ((DWORD)p[1] << 8) |
           ((DWORD)p[2] << 16) |
           ((DWORD)p[3] << 24);
}

static int32_t dm_read_i32_le(const BYTE *p) {
    return (int32_t)dm_read_u32_le(p);
}

static WORD dm_read_u16_be(const BYTE *p) {
    return (WORD)(((WORD)p[0] << 8) | (WORD)p[1]);
}

static DWORD dm_read_u32_be(const BYTE *p) {
    return ((DWORD)p[0] << 24) |
           ((DWORD)p[1] << 16) |
           ((DWORD)p[2] << 8) |
           ((DWORD)p[3]);
}

static void dm_copy_bytes(BYTE *dst, const BYTE *src, uint32_t n) {
    uint32_t i;
    for (i = 0; i < n; i++) {
        dst[i] = src[i];
    }
}

/* ---- Static scratch buffer for JS wasm callers ---- */

#define DMUS_SCRATCH_SIZE 65536u
static BYTE g_scratch[DMUS_SCRATCH_SIZE];

WASM_EXPORT BYTE *dmusic_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t dmusic_get_scratch_size(void) {
    return DMUS_SCRATCH_SIZE;
}

/* ---- FOURCC utilities ---- */

WASM_EXPORT DWORD dmusic_make_fourcc(BYTE c0, BYTE c1, BYTE c2, BYTE c3) {
    return MAKE_FOURCC(c0, c1, c2, c3);
}

WASM_EXPORT DWORD dmusic_riff_align(DWORD dwSize) {
    return dwSize + (dwSize & 1u);
}

WASM_EXPORT BOOL dmusic_is_container_fourcc(DWORD fcc) {
    return (fcc == FOURCC_RIFF || fcc == FOURCC_LIST) ? TRUE : FALSE;
}

WASM_EXPORT BOOL dmusic_is_valid_form_fourcc(DWORD fcc) {
    return (fcc == FOURCC_DLS  ||
            fcc == FOURCC_RMID ||
            fcc == FOURCC_SNG  ||
            fcc == FOURCC_WAVE ||
            fcc == FOURCC_DMST ||
            fcc == FOURCC_DMSG) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT dmusic_riff_validate_header(const BYTE *data, uint32_t size, DWORD expected_form) {
    DWORD ckid;
    DWORD cksize;
    DWORD form;

    if (data == NULL || size < 12u) {
        return E_INVALIDARG;
    }
    ckid = dm_read_u32_le(data);
    cksize = dm_read_u32_le(data + 4);
    form = dm_read_u32_le(data + 8);
    if (ckid != FOURCC_RIFF) {
        return DMUS_E_CANNOTREAD;
    }
    if (cksize < 4u || cksize > size - 8u) {
        return DMUS_E_DESCEND_CHUNK_FAIL;
    }
    if (expected_form != 0u) {
        if (form != expected_form) {
            return (expected_form == FOURCC_DLS) ? DMUS_E_NOTADLSCOL : DMUS_E_CHUNKNOTFOUND;
        }
    } else if (!dmusic_is_valid_form_fourcc(form)) {
        return DMUS_E_CHUNKNOTFOUND;
    }
    return S_OK;
}

/* ---- RIFF/LIST parser pool (dmusic/dlsstrm.h, dlsstrm.cpp) ---- */

#define DMUS_MAX_RIFF_PARSERS   8u
#define DMUS_MAX_RIFF_DEPTH     16u

typedef struct _DM_RIFF_CHUNK {
    FOURCC   ckid;
    uint32_t cksize;
    FOURCC   fccType;
    uint32_t data_offset; /* offset of payload byte 0 (after ckid+cksize) */
    uint32_t lRead;       /* bytes read inside this chunk (4 if container after fccType) */
} DM_RIFF_CHUNK;

typedef struct _DM_RIFF_PARSER {
    BOOL          active;
    const BYTE   *data;
    uint32_t      size;
    uint32_t      pos;
    int32_t       depth;        /* index of current chunk frame, 0..MAX-1 */
    BOOL          first_pass;
    DM_RIFF_CHUNK stack[DMUS_MAX_RIFF_DEPTH];
} DM_RIFF_PARSER;

static DM_RIFF_PARSER g_riff_parsers[DMUS_MAX_RIFF_PARSERS];

static DM_RIFF_PARSER *get_riff_parser(uint32_t id) {
    if (id >= DMUS_MAX_RIFF_PARSERS) {
        return NULL;
    }
    return &g_riff_parsers[id];
}

WASM_EXPORT HRESULT dmusic_riff_init(uint32_t parser_id, const BYTE *data, uint32_t size) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    uint32_t i;

    if (p == NULL || data == NULL || size < 8u) {
        return E_INVALIDARG;
    }
    p->active = TRUE;
    p->data = data;
    p->size = size;
    p->pos = 0u;
    p->depth = 0;
    p->first_pass = TRUE;
    for (i = 0; i < DMUS_MAX_RIFF_DEPTH; i++) {
        p->stack[i].ckid = 0u;
        p->stack[i].cksize = 0u;
        p->stack[i].fccType = 0u;
        p->stack[i].data_offset = 0u;
        p->stack[i].lRead = 0u;
    }
    return S_OK;
}

WASM_EXPORT void dmusic_riff_reset(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    if (p == NULL) {
        return;
    }
    p->active = FALSE;
    p->data = NULL;
    p->size = 0u;
    p->pos = 0u;
    p->depth = 0;
    p->first_pass = TRUE;
}

WASM_EXPORT BOOL dmusic_riff_more_chunks(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    DM_RIFF_CHUNK *cur;
    DM_RIFF_CHUNK *parent;

    if (p == NULL || !p->active) {
        return FALSE;
    }
    cur = &p->stack[p->depth];
    if (p->depth > 0) {
        parent = &p->stack[p->depth - 1];
        if (parent->cksize < 8u) {
            return FALSE;
        }
        return (parent->lRead <= parent->cksize - 8u) ? TRUE : FALSE;
    }
    return (cur->lRead == 0u && cur->ckid == 0u && p->pos + 8u <= p->size) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT dmusic_riff_enter_chunk(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    DM_RIFF_CHUNK *cur;

    if (p == NULL || !p->active) {
        return E_INVALIDARG;
    }
    if (p->pos + 8u > p->size) {
        return DMUS_E_DESCEND_CHUNK_FAIL;
    }
    cur = &p->stack[p->depth];
    cur->ckid = dm_read_u32_le(p->data + p->pos);
    cur->cksize = dm_read_u32_le(p->data + p->pos + 4u);
    cur->fccType = 0u;
    cur->data_offset = p->pos + 8u;
    cur->lRead = 0u;
    p->pos += 8u;

    if (cur->cksize > p->size - p->pos) {
        return DMUS_E_DESCEND_CHUNK_FAIL;
    }
    if (cur->ckid == FOURCC_RIFF || cur->ckid == FOURCC_LIST) {
        if (cur->cksize < 4u || p->pos + 4u > p->size) {
            return DMUS_E_DESCEND_CHUNK_FAIL;
        }
        cur->fccType = dm_read_u32_le(p->data + p->pos);
        cur->lRead = 4u;
        p->pos += 4u;
    }
    return S_OK;
}

WASM_EXPORT HRESULT dmusic_riff_leave_chunk(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    DM_RIFF_CHUNK *cur;
    uint32_t aligned;
    uint32_t end_pos;

    if (p == NULL || !p->active) {
        return E_INVALIDARG;
    }
    cur = &p->stack[p->depth];
    aligned = dmusic_riff_align(cur->cksize);
    end_pos = cur->data_offset + aligned;
    if (end_pos <= p->size) {
        p->pos = end_pos;
    } else if ((cur->cksize & 1u) && (cur->data_offset + cur->cksize == p->size)) {
        /* Odd-length final chunk at EOF is permitted by dlsstrm.cpp. */
        p->pos = p->size;
    } else {
        return DMUS_E_DESCEND_CHUNK_FAIL;
    }
    cur->lRead = aligned;
    if (p->depth > 0) {
        DM_RIFF_CHUNK *parent = &p->stack[p->depth - 1];
        uint32_t consumed = aligned + 8u;
        uint32_t parent_aligned = dmusic_riff_align(parent->cksize);
        if (consumed > parent_aligned - parent->lRead) {
            parent->lRead = parent_aligned;
            return DMUS_E_DESCEND_CHUNK_FAIL;
        }
        parent->lRead += consumed;
    }
    return S_OK;
}

WASM_EXPORT BOOL dmusic_riff_next_chunk(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    HRESULT hr;

    if (p == NULL || !p->active) {
        return FALSE;
    }
    if (p->first_pass) {
        p->first_pass = FALSE;
    } else {
        hr = dmusic_riff_leave_chunk(parser_id);
        if (hr != S_OK) {
            return FALSE;
        }
    }
    if (!dmusic_riff_more_chunks(parser_id)) {
        return FALSE;
    }
    hr = dmusic_riff_enter_chunk(parser_id);
    return (hr == S_OK) ? TRUE : FALSE;
}

WASM_EXPORT HRESULT dmusic_riff_enter_list(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    DM_RIFF_CHUNK *cur;

    if (p == NULL || !p->active) {
        return E_INVALIDARG;
    }
    cur = &p->stack[p->depth];
    if (cur->ckid != FOURCC_RIFF && cur->ckid != FOURCC_LIST) {
        return DMUS_E_CHUNKNOTFOUND;
    }
    if ((uint32_t)(p->depth + 1) >= DMUS_MAX_RIFF_DEPTH) {
        return E_OUTOFMEMORY;
    }
    p->depth++;
    p->stack[p->depth].ckid = 0u;
    p->stack[p->depth].cksize = 0u;
    p->stack[p->depth].fccType = 0u;
    p->stack[p->depth].data_offset = 0u;
    p->stack[p->depth].lRead = 0u;
    p->first_pass = TRUE;
    return S_OK;
}

WASM_EXPORT HRESULT dmusic_riff_leave_list(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);

    if (p == NULL || !p->active || p->depth <= 0) {
        return E_INVALIDARG;
    }
    p->depth--;
    p->first_pass = FALSE;
    return S_OK;
}

WASM_EXPORT DWORD dmusic_riff_get_ckid(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    return (p != NULL && p->active) ? p->stack[p->depth].ckid : 0u;
}

WASM_EXPORT uint32_t dmusic_riff_get_cksize(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    return (p != NULL && p->active) ? p->stack[p->depth].cksize : 0u;
}

WASM_EXPORT DWORD dmusic_riff_get_fcctype(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    return (p != NULL && p->active) ? p->stack[p->depth].fccType : 0u;
}

WASM_EXPORT uint32_t dmusic_riff_get_data_offset(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    return (p != NULL && p->active) ? p->stack[p->depth].data_offset : 0u;
}

WASM_EXPORT uint32_t dmusic_riff_get_read(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    return (p != NULL && p->active) ? p->stack[p->depth].lRead : 0u;
}

WASM_EXPORT uint32_t dmusic_riff_get_depth(uint32_t parser_id) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    return (p != NULL && p->active) ? (uint32_t)p->depth : 0u;
}

WASM_EXPORT uint32_t dmusic_riff_read(uint32_t parser_id, BYTE *out, uint32_t cb) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    DM_RIFF_CHUNK *cur;
    uint32_t avail;

    if (p == NULL || !p->active || out == NULL) {
        return 0u;
    }
    cur = &p->stack[p->depth];
    if (cur->lRead >= cur->cksize) {
        return 0u;
    }
    avail = cur->cksize - cur->lRead;
    if (cb > avail) {
        cb = avail;
    }
    if (p->pos + cb > p->size) {
        cb = p->size - p->pos;
    }
    dm_copy_bytes(out, p->data + p->pos, cb);
    p->pos += cb;
    cur->lRead += cb;
    return cb;
}

WASM_EXPORT uint32_t dmusic_riff_skip(uint32_t parser_id, uint32_t cb) {
    DM_RIFF_PARSER *p = get_riff_parser(parser_id);
    DM_RIFF_CHUNK *cur;
    uint32_t avail;

    if (p == NULL || !p->active) {
        return 0u;
    }
    cur = &p->stack[p->depth];
    if (cur->lRead >= cur->cksize) {
        return 0u;
    }
    avail = cur->cksize - cur->lRead;
    if (cb > avail) {
        cb = avail;
    }
    if (p->pos + cb > p->size) {
        cb = p->size - p->pos;
    }
    p->pos += cb;
    cur->lRead += cb;
    return cb;
}

WASM_EXPORT BOOL dmusic_riff_find_chunk(uint32_t parser_id, DWORD target_ckid, DWORD target_fcc) {
    while (dmusic_riff_next_chunk(parser_id)) {
        DWORD ckid = dmusic_riff_get_ckid(parser_id);
        DWORD fcc = dmusic_riff_get_fcctype(parser_id);
        if (ckid == target_ckid) {
            if (target_fcc == 0u || fcc == target_fcc) {
                return TRUE;
            }
        }
    }
    return FALSE;
}

/* ---- DLS structure parsers (public/sdk/inc/dls1.h) ---- */

WASM_EXPORT HRESULT dmusic_dls_parse_colh(const BYTE *data, uint32_t size, DWORD *out_instruments) {
    if (data == NULL || out_instruments == NULL || size < 4u) {
        return E_INVALIDARG;
    }
    *out_instruments = dm_read_u32_le(data);
    return S_OK;
}

WASM_EXPORT HRESULT dmusic_dls_parse_insh(
    const BYTE *data, uint32_t size,
    DWORD *out_regions, DWORD *out_bank, DWORD *out_instrument)
{
    if (data == NULL || size < 12u) {
        return E_INVALIDARG;
    }
    if (out_regions != NULL) {
        *out_regions = dm_read_u32_le(data);
    }
    if (out_bank != NULL) {
        *out_bank = dm_read_u32_le(data + 4u);
    }
    if (out_instrument != NULL) {
        *out_instrument = dm_read_u32_le(data + 8u);
    }
    return S_OK;
}

WASM_EXPORT HRESULT dmusic_dls_parse_rgnh(
    const BYTE *data, uint32_t size,
    DWORD *out_key_low, DWORD *out_key_high,
    DWORD *out_vel_low, DWORD *out_vel_high,
    DWORD *out_options, DWORD *out_key_group)
{
    if (data == NULL || size < 12u) {
        return E_INVALIDARG;
    }
    if (out_key_low != NULL)   *out_key_low   = dm_read_u16_le(data + 0u);
    if (out_key_high != NULL)  *out_key_high  = dm_read_u16_le(data + 2u);
    if (out_vel_low != NULL)   *out_vel_low   = dm_read_u16_le(data + 4u);
    if (out_vel_high != NULL)  *out_vel_high  = dm_read_u16_le(data + 6u);
    if (out_options != NULL)   *out_options   = dm_read_u16_le(data + 8u);
    if (out_key_group != NULL) *out_key_group = dm_read_u16_le(data + 10u);
    return S_OK;
}

WASM_EXPORT HRESULT dmusic_dls_parse_wsmp(
    const BYTE *data, uint32_t size,
    DWORD *out_unity_note, int32_t *out_fine_tune,
    int32_t *out_attenuation, DWORD *out_options, DWORD *out_loops)
{
    if (data == NULL || size < 20u) {
        return E_INVALIDARG;
    }
    if (out_unity_note != NULL)  *out_unity_note  = dm_read_u16_le(data + 4u);
    if (out_fine_tune != NULL)   *out_fine_tune   = dm_read_i16_le(data + 6u);
    if (out_attenuation != NULL) *out_attenuation = dm_read_i32_le(data + 8u);
    if (out_options != NULL)     *out_options     = dm_read_u32_le(data + 12u);
    if (out_loops != NULL)       *out_loops       = dm_read_u32_le(data + 16u);
    return S_OK;
}

/* ---- VLQ encode/decode with 4-byte overflow guard (midifile.cpp) ---- */

WASM_EXPORT uint32_t dmusic_vlq_encoded_len(uint32_t value) {
    if (value <= 0x0000007Fu) return 1u;
    if (value <= 0x00003FFFu) return 2u;
    if (value <= 0x001FFFFFu) return 3u;
    if (value <= 0x0FFFFFFFu) return 4u;
    return 0u;
}

WASM_EXPORT uint32_t dmusic_vlq_decode(
    const BYTE *data, uint32_t size, uint32_t offset, uint32_t *out_value)
{
    uint32_t value = 0u;
    uint32_t i;

    if (data == NULL || out_value == NULL || offset >= size) {
        return 0u;
    }
    *out_value = 0u;
    for (i = 0u; i < 4u; i++) {
        BYTE b;
        if (offset + i >= size) {
            return 0u; /* truncated VLQ */
        }
        b = data[offset + i];
        value = (value << 7) | (uint32_t)(b & 0x7Fu);
        if ((b & 0x80u) == 0u) {
            *out_value = value;
            return i + 1u;
        }
    }
    /* More than 4 bytes violates SMF 28-bit VLQ bound. */
    return 0u;
}

WASM_EXPORT uint32_t dmusic_vlq_encode(uint32_t value, BYTE *out, uint32_t out_cap) {
    uint32_t len = dmusic_vlq_encoded_len(value);
    uint32_t i;

    if (len == 0u || out == NULL || out_cap < len) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        uint32_t shift = (len - 1u - i) * 7u;
        BYTE b = (BYTE)((value >> shift) & 0x7Fu);
        if (i + 1u < len) {
            b |= 0x80u;
        }
        out[i] = b;
    }
    return len;
}

/* ---- SMF header / track header parser (dmime/midifile.cpp) ---- */

WASM_EXPORT HRESULT dmusic_smf_parse_header(
    const BYTE *data, uint32_t size,
    uint32_t *out_format, uint32_t *out_tracks,
    uint32_t *out_ppqn, uint32_t *out_first_track_offset)
{
    uint32_t off = 0u;
    DWORD id;
    DWORD hdr_len;
    WORD format;
    WORD ntracks;
    WORD ppqn;

    if (data == NULL || size < 14u) {
        return E_INVALIDARG;
    }
    /* Support RIFF 'RMID' wrapper containing a 'data' chunk. */
    if (dm_read_u32_le(data) == FOURCC_RIFF) {
        if (size < 20u || dm_read_u32_le(data + 8u) != FOURCC_RMID) {
            return DMUS_E_CANNOTREAD;
        }
        off = 12u;
        while (off + 8u <= size) {
            DWORD ck = dm_read_u32_le(data + off);
            DWORD ck_len = dm_read_u32_le(data + off + 4u);
            off += 8u;
            if (ck == FOURCC_DATA) {
                break;
            }
            ck_len = dmusic_riff_align(ck_len);
            if (ck_len > size - off) {
                return DMUS_E_CANNOTREAD;
            }
            off += ck_len;
        }
        if (off + 14u > size) {
            return DMUS_E_CANNOTREAD;
        }
    }

    id = dm_read_u32_be(data + off);
    if (id != SMF_MTHD_BE) {
        return DMUS_E_CANNOTREAD;
    }
    hdr_len = dm_read_u32_be(data + off + 4u);
    if (hdr_len < 6u || hdr_len > size - (off + 8u)) {
        return DMUS_E_CANNOTREAD;
    }
    format = dm_read_u16_be(data + off + 8u);
    ntracks = dm_read_u16_be(data + off + 10u);
    ppqn = dm_read_u16_be(data + off + 12u);
    if (format > 2u || ppqn == 0u) {
        return DMUS_E_CANNOTREAD;
    }

    if (out_format != NULL)             *out_format = format;
    if (out_tracks != NULL)             *out_tracks = ntracks;
    if (out_ppqn != NULL)               *out_ppqn = ppqn;
    if (out_first_track_offset != NULL) *out_first_track_offset = off + 8u + hdr_len;
    return S_OK;
}

WASM_EXPORT HRESULT dmusic_smf_parse_track_header(
    const BYTE *data, uint32_t size, uint32_t offset,
    uint32_t *out_track_len, uint32_t *out_data_offset)
{
    DWORD id;
    DWORD len;

    if (data == NULL || offset > size || size - offset < 8u) {
        return E_INVALIDARG;
    }
    id = dm_read_u32_be(data + offset);
    if (id != SMF_MTRK_BE) {
        return DMUS_E_CHUNKNOTFOUND;
    }
    len = dm_read_u32_be(data + offset + 4u);
    if (len > size - (offset + 8u)) {
        return DMUS_E_DESCEND_CHUNK_FAIL;
    }
    if (out_track_len != NULL)   *out_track_len = len;
    if (out_data_offset != NULL) *out_data_offset = offset + 8u;
    return S_OK;
}

WASM_EXPORT uint32_t dmusic_smf_convert_time(uint32_t raw_time, uint32_t src_ppqn) {
    uint64_t d;
    if (src_ppqn == 0u) {
        return raw_time;
    }
    if (src_ppqn == DMUS_PPQ) {
        return raw_time;
    }
    d = (uint64_t)raw_time * (uint64_t)DMUS_PPQ;
    d /= (uint64_t)src_ppqn;
    return (uint32_t)d;
}

WASM_EXPORT uint32_t dmusic_smf_convert_time_to_ppqn(uint32_t dmus_time, uint32_t dst_ppqn) {
    uint64_t d;
    if (dst_ppqn == 0u) {
        return dmus_time;
    }
    if (dst_ppqn == DMUS_PPQ) {
        return dmus_time;
    }
    d = (uint64_t)dmus_time * (uint64_t)dst_ppqn;
    d /= (uint64_t)DMUS_PPQ;
    return (uint32_t)d;
}

/* ---- MIDI status utilities & track event reader (dmime/midifile.cpp) ---- */

WASM_EXPORT uint32_t dmusic_midi_channel_data_len(BYTE status) {
    if (status < 0x80u || status >= 0xF0u) {
        return 0u;
    }
    switch (status & 0xF0u) {
    case MIDI_PCHANGE:
    case MIDI_MTOUCH:
        return 1u;
    case MIDI_NOTEOFF:
    case MIDI_NOTEON:
    case MIDI_PTOUCH:
    case MIDI_CCHANGE:
    case MIDI_PBEND:
        return 2u;
    default:
        return 0u;
    }
}

WASM_EXPORT BOOL dmusic_midi_is_realtime_status(BYTE status) {
    return (status >= MIDI_CLOCK) ? TRUE : FALSE;
}

WASM_EXPORT DWORD dmusic_midi_pack_short_msg(BYTE status, BYTE data1, BYTE data2) {
    return (DWORD)status | ((DWORD)data1 << 8) | ((DWORD)data2 << 16);
}

WASM_EXPORT BYTE dmusic_midi_normalize_status(BYTE status, BYTE data2) {
    if ((status & 0xF0u) == MIDI_NOTEON && data2 == 0u) {
        return (BYTE)(MIDI_NOTEOFF | (status & 0x0Fu));
    }
    return status;
}

#define DMUS_MAX_MIDI_READERS 8u

typedef struct _DM_MIDI_EVENT {
    uint32_t type;
    BYTE     status;
    BYTE     channel;
    BYTE     data1;
    BYTE     data2;
    BYTE     meta_type;
    BYTE     timesig_num;
    BYTE     timesig_den;
    BYTE     pad;
    uint32_t delta_ticks;
    uint32_t abs_ticks;
    uint32_t dmus_time;
    uint32_t data_offset;
    uint32_t data_len;
    uint32_t tempo_us;
} DM_MIDI_EVENT;

typedef struct _DM_MIDI_READER {
    BOOL          active;
    const BYTE   *data;
    uint32_t      size;
    uint32_t      pos;
    uint32_t      end;
    uint32_t      ppqn;
    uint32_t      abs_ticks;
    BYTE          running_status;
    DM_MIDI_EVENT ev;
} DM_MIDI_READER;

static DM_MIDI_READER g_midi_readers[DMUS_MAX_MIDI_READERS];

static DM_MIDI_READER *get_midi_reader(uint32_t id) {
    if (id >= DMUS_MAX_MIDI_READERS) {
        return NULL;
    }
    return &g_midi_readers[id];
}

static void clear_midi_event(DM_MIDI_EVENT *ev) {
    ev->type = DMUS_EVT_NONE;
    ev->status = 0u;
    ev->channel = 0u;
    ev->data1 = 0u;
    ev->data2 = 0u;
    ev->meta_type = 0u;
    ev->timesig_num = 0u;
    ev->timesig_den = 0u;
    ev->pad = 0u;
    ev->delta_ticks = 0u;
    ev->abs_ticks = 0u;
    ev->dmus_time = 0u;
    ev->data_offset = 0u;
    ev->data_len = 0u;
    ev->tempo_us = 0u;
}

WASM_EXPORT HRESULT dmusic_midi_reader_init(
    uint32_t reader_id, const BYTE *data, uint32_t size,
    uint32_t track_offset, uint32_t track_len, uint32_t ppqn)
{
    DM_MIDI_READER *r = get_midi_reader(reader_id);
    if (r == NULL || data == NULL || track_offset > size || track_len > size - track_offset) {
        return E_INVALIDARG;
    }
    r->active = TRUE;
    r->data = data;
    r->size = size;
    r->pos = track_offset;
    r->end = track_offset + track_len;
    r->ppqn = (ppqn == 0u) ? DMUS_PPQ : ppqn;
    r->abs_ticks = 0u;
    r->running_status = 0u;
    clear_midi_event(&r->ev);
    return S_OK;
}

WASM_EXPORT int32_t dmusic_midi_reader_next_event(uint32_t reader_id) {
    DM_MIDI_READER *r = get_midi_reader(reader_id);
    uint32_t delta = 0u;
    uint32_t vlq_len;
    BYTE b;
    BYTE status;

    if (r == NULL || !r->active) {
        return E_INVALIDARG;
    }
    clear_midi_event(&r->ev);
    if (r->pos >= r->end) {
        return 0;
    }

    vlq_len = dmusic_vlq_decode(r->data, r->end, r->pos, &delta);
    if (vlq_len == 0u) {
        return DMUS_E_CANNOTREAD;
    }
    r->pos += vlq_len;
    r->abs_ticks += delta;
    r->ev.delta_ticks = delta;
    r->ev.abs_ticks = r->abs_ticks;
    r->ev.dmus_time = dmusic_smf_convert_time(r->abs_ticks, r->ppqn);

    if (r->pos >= r->end) {
        return DMUS_E_CANNOTREAD;
    }
    b = r->data[r->pos];
    if (b < 0x80u) {
        if (r->running_status < 0x80u || r->running_status >= 0xF0u) {
            return DMUS_E_CANNOTREAD;
        }
        status = r->running_status;
    } else {
        status = b;
        r->pos++;
    }

    if (status < 0xF0u) {
        uint32_t dlen = dmusic_midi_channel_data_len(status);
        r->running_status = status;
        if (dlen == 0u || r->pos + dlen > r->end) {
            return DMUS_E_CANNOTREAD;
        }
        r->ev.type = DMUS_EVT_CHANNEL;
        r->ev.channel = (BYTE)(status & 0x0Fu);
        r->ev.data1 = r->data[r->pos++];
        r->ev.data2 = (dlen == 2u) ? r->data[r->pos++] : 0u;
        if ((status & 0xF0u) == MIDI_NOTEON && r->ev.data2 == 0u) {
            r->ev.status = (BYTE)(MIDI_NOTEOFF | r->ev.channel);
        } else {
            r->ev.status = status;
        }
        r->ev.data_len = dlen;
        return 1;
    }

    if (status >= MIDI_CLOCK && status != MIDI_META) {
        /* Real-time system messages do not cancel running status. */
        r->ev.type = DMUS_EVT_REALTIME;
        r->ev.status = status;
        return 1;
    }

    if (status == MIDI_SYSEX || status == MIDI_EOX) {
        uint32_t sysex_len = 0u;
        uint32_t slen_bytes = dmusic_vlq_decode(r->data, r->end, r->pos, &sysex_len);
        if (slen_bytes == 0u) {
            return DMUS_E_CANNOTREAD;
        }
        r->pos += slen_bytes;
        if (sysex_len > r->end - r->pos) {
            return DMUS_E_CANNOTREAD;
        }
        r->running_status = 0u;
        r->ev.type = DMUS_EVT_SYSEX;
        r->ev.status = status;
        r->ev.data_offset = r->pos;
        r->ev.data_len = sysex_len;
        r->pos += sysex_len;
        return 1;
    }

    if (status == MIDI_META) {
        BYTE meta_type;
        uint32_t meta_len = 0u;
        uint32_t mlen_bytes;

        if (r->pos >= r->end) {
            return DMUS_E_CANNOTREAD;
        }
        meta_type = r->data[r->pos++];
        mlen_bytes = dmusic_vlq_decode(r->data, r->end, r->pos, &meta_len);
        if (mlen_bytes == 0u) {
            return DMUS_E_CANNOTREAD;
        }
        r->pos += mlen_bytes;
        if (meta_len > r->end - r->pos) {
            return DMUS_E_CANNOTREAD;
        }
        r->running_status = 0u;
        r->ev.type = DMUS_EVT_META;
        r->ev.status = status;
        r->ev.meta_type = meta_type;
        r->ev.data_offset = r->pos;
        r->ev.data_len = meta_len;

        if (meta_type == MIDI_META_TEMPO && meta_len == 3u) {
            uint32_t us = ((uint32_t)r->data[r->pos] << 16) |
                          ((uint32_t)r->data[r->pos + 1u] << 8) |
                          (uint32_t)r->data[r->pos + 2u];
            r->ev.tempo_us = (us == 0u) ? 1u : us;
        } else if (meta_type == MIDI_META_TIMESIG && meta_len >= 2u) {
            BYTE num = r->data[r->pos];
            BYTE den_pow = r->data[r->pos + 1u];
            r->ev.timesig_num = num;
            r->ev.timesig_den = (den_pow < 8u) ? (BYTE)(1u << den_pow) : 0u;
        }
        r->pos += meta_len;
        return 1;
    }

    return DMUS_E_CANNOTREAD;
}

WASM_EXPORT uint32_t dmusic_midi_event_type(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.type : DMUS_EVT_NONE;
}
WASM_EXPORT BYTE dmusic_midi_event_status(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.status : 0u;
}
WASM_EXPORT BYTE dmusic_midi_event_channel(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.channel : 0u;
}
WASM_EXPORT BYTE dmusic_midi_event_data1(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.data1 : 0u;
}
WASM_EXPORT BYTE dmusic_midi_event_data2(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.data2 : 0u;
}
WASM_EXPORT uint32_t dmusic_midi_event_delta_ticks(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.delta_ticks : 0u;
}
WASM_EXPORT uint32_t dmusic_midi_event_abs_ticks(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.abs_ticks : 0u;
}
WASM_EXPORT uint32_t dmusic_midi_event_dmus_time(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.dmus_time : 0u;
}
WASM_EXPORT BYTE dmusic_midi_event_meta_type(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.meta_type : 0u;
}
WASM_EXPORT uint32_t dmusic_midi_event_data_offset(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.data_offset : 0u;
}
WASM_EXPORT uint32_t dmusic_midi_event_data_len(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.data_len : 0u;
}
WASM_EXPORT BYTE dmusic_midi_reader_running_status(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->running_status : 0u;
}
WASM_EXPORT uint32_t dmusic_midi_event_tempo_us(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.tempo_us : 0u;
}
WASM_EXPORT BYTE dmusic_midi_event_timesig_num(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.timesig_num : 0u;
}
WASM_EXPORT BYTE dmusic_midi_event_timesig_den(uint32_t id) {
    DM_MIDI_READER *r = get_midi_reader(id);
    return (r != NULL) ? r->ev.timesig_den : 0u;
}

/* ---- Tempo / PPQN / time conversion (dmime/dmperf.cpp, midifile.cpp) ---- */

static double clamp_bpm(double bpm) {
    if (bpm < DMUS_TEMPO_MIN) return DMUS_TEMPO_MIN;
    if (bpm > DMUS_TEMPO_MAX) return DMUS_TEMPO_MAX;
    return bpm;
}

WASM_EXPORT uint32_t dmusic_bpm_to_us_per_quarter(double bpm) {
    double clamped = clamp_bpm(bpm);
    double us = (DMUS_US_PER_MINUTE / clamped) + 0.5;
    if (us < 1.0) return 1u;
    return (uint32_t)us;
}

WASM_EXPORT double dmusic_us_per_quarter_to_bpm(uint32_t us_per_quarter) {
    if (us_per_quarter == 0u) {
        us_per_quarter = 1u;
    }
    return DMUS_US_PER_MINUTE / (double)us_per_quarter;
}

WASM_EXPORT REFERENCE_TIME dmusic_music_to_reference_time(MUSIC_TIME mt_time, double bpm) {
    double clamped = clamp_bpm(bpm);
    int64_t rt = (int64_t)mt_time * DMUS_REF_PER_MINUTE;
    if (rt >= 0) {
        rt += (int64_t)(DMUS_PPQ / 2u);
    } else {
        rt -= (int64_t)(DMUS_PPQ / 2u);
    }
    rt /= (int64_t)DMUS_PPQ;
    return (REFERENCE_TIME)((double)rt / clamped);
}

WASM_EXPORT MUSIC_TIME dmusic_reference_to_music_time(REFERENCE_TIME rt_time, double bpm) {
    double clamped = clamp_bpm(bpm);
    double num = (double)rt_time * (double)DMUS_PPQ * clamped;
    if (num >= 0.0) {
        num += (double)(DMUS_REF_PER_MINUTE / 2LL);
    } else {
        num -= (double)(DMUS_REF_PER_MINUTE / 2LL);
    }
    return (MUSIC_TIME)(num / (double)DMUS_REF_PER_MINUTE);
}

WASM_EXPORT uint32_t dmusic_beat_ticks(BYTE beat_denom) {
    if (beat_denom == 0u) {
        return DMUS_PPQ;
    }
    return (DMUS_PPQ * 4u) / (uint32_t)beat_denom;
}

WASM_EXPORT uint32_t dmusic_beats_per_measure_ticks(BYTE beat_denom, BYTE beats_per_measure) {
    return dmusic_beat_ticks(beat_denom) * (uint32_t)beats_per_measure;
}

WASM_EXPORT uint32_t dmusic_grid_ticks(BYTE beat_denom, uint32_t grids_per_beat) {
    uint32_t beat = dmusic_beat_ticks(beat_denom);
    if (grids_per_beat == 0u) {
        return beat;
    }
    return beat / grids_per_beat;
}

/* ---- Segment tempo track pool (dmime/tempotrk.cpp) ---- */

#define DMUS_MAX_TEMPO_TRACKS   4u
#define DMUS_MAX_TEMPO_EVENTS   64u

typedef struct _DM_TEMPO_ITEM {
    MUSIC_TIME mtTime;
    double     dblTempo;
} DM_TEMPO_ITEM;

typedef struct _DM_TEMPO_TRACK {
    uint32_t      count;
    DM_TEMPO_ITEM events[DMUS_MAX_TEMPO_EVENTS];
} DM_TEMPO_TRACK;

static DM_TEMPO_TRACK g_tempo_tracks[DMUS_MAX_TEMPO_TRACKS];

WASM_EXPORT void dmusic_tempo_track_reset(uint32_t track_id) {
    if (track_id >= DMUS_MAX_TEMPO_TRACKS) {
        return;
    }
    g_tempo_tracks[track_id].count = 0u;
}

WASM_EXPORT HRESULT dmusic_tempo_track_add(uint32_t track_id, MUSIC_TIME mt_time, double bpm) {
    DM_TEMPO_TRACK *t;
    uint32_t i;
    uint32_t pos;

    if (track_id >= DMUS_MAX_TEMPO_TRACKS) {
        return E_INVALIDARG;
    }
    t = &g_tempo_tracks[track_id];
    bpm = clamp_bpm(bpm);

    for (pos = 0u; pos < t->count; pos++) {
        if (t->events[pos].mtTime == mt_time) {
            t->events[pos].dblTempo = bpm;
            return S_OK;
        }
        if (t->events[pos].mtTime > mt_time) {
            break;
        }
    }
    if (t->count >= DMUS_MAX_TEMPO_EVENTS) {
        return E_OUTOFMEMORY;
    }
    for (i = t->count; i > pos; i--) {
        t->events[i] = t->events[i - 1u];
    }
    t->events[pos].mtTime = mt_time;
    t->events[pos].dblTempo = bpm;
    t->count++;
    return S_OK;
}

WASM_EXPORT uint32_t dmusic_tempo_track_count(uint32_t track_id) {
    if (track_id >= DMUS_MAX_TEMPO_TRACKS) {
        return 0u;
    }
    return g_tempo_tracks[track_id].count;
}

WASM_EXPORT double dmusic_tempo_track_get_tempo_at(uint32_t track_id, MUSIC_TIME mt_time) {
    DM_TEMPO_TRACK *t;
    double cur = DMUS_DEFAULT_TEMPO;
    uint32_t i;

    if (track_id >= DMUS_MAX_TEMPO_TRACKS) {
        return DMUS_DEFAULT_TEMPO;
    }
    t = &g_tempo_tracks[track_id];
    for (i = 0u; i < t->count; i++) {
        if (t->events[i].mtTime > mt_time) {
            break;
        }
        cur = t->events[i].dblTempo;
    }
    return cur;
}

WASM_EXPORT REFERENCE_TIME dmusic_tempo_track_music_to_ref(uint32_t track_id, MUSIC_TIME mt_time) {
    DM_TEMPO_TRACK *t;
    MUSIC_TIME cur_mt = 0;
    double cur_bpm = DMUS_DEFAULT_TEMPO;
    REFERENCE_TIME total_rt = 0;
    uint32_t i;

    if (track_id >= DMUS_MAX_TEMPO_TRACKS || mt_time <= 0) {
        return dmusic_music_to_reference_time(mt_time, DMUS_DEFAULT_TEMPO);
    }
    t = &g_tempo_tracks[track_id];
    for (i = 0u; i < t->count; i++) {
        MUSIC_TIME ev_mt = t->events[i].mtTime;
        if (ev_mt <= cur_mt) {
            cur_bpm = t->events[i].dblTempo;
            continue;
        }
        if (ev_mt >= mt_time) {
            break;
        }
        total_rt += dmusic_music_to_reference_time(ev_mt - cur_mt, cur_bpm);
        cur_mt = ev_mt;
        cur_bpm = t->events[i].dblTempo;
    }
    total_rt += dmusic_music_to_reference_time(mt_time - cur_mt, cur_bpm);
    return total_rt;
}

WASM_EXPORT MUSIC_TIME dmusic_tempo_track_ref_to_music(uint32_t track_id, REFERENCE_TIME rt_time) {
    DM_TEMPO_TRACK *t;
    MUSIC_TIME cur_mt = 0;
    double cur_bpm = DMUS_DEFAULT_TEMPO;
    REFERENCE_TIME cur_rt = 0;
    uint32_t i;

    if (track_id >= DMUS_MAX_TEMPO_TRACKS || rt_time <= 0) {
        return dmusic_reference_to_music_time(rt_time, DMUS_DEFAULT_TEMPO);
    }
    t = &g_tempo_tracks[track_id];
    for (i = 0u; i < t->count; i++) {
        MUSIC_TIME ev_mt = t->events[i].mtTime;
        REFERENCE_TIME seg_rt;
        if (ev_mt <= cur_mt) {
            cur_bpm = t->events[i].dblTempo;
            continue;
        }
        seg_rt = dmusic_music_to_reference_time(ev_mt - cur_mt, cur_bpm);
        if (cur_rt + seg_rt >= rt_time) {
            break;
        }
        cur_rt += seg_rt;
        cur_mt = ev_mt;
        cur_bpm = t->events[i].dblTempo;
    }
    return cur_mt + dmusic_reference_to_music_time(rt_time - cur_rt, cur_bpm);
}

/* ---- Freestanding exp2 / log2 and note-number <-> Hz math ---- */

static double dm_exp2(double x) {
    int32_t k;
    double f;
    double y;
    double term;
    double scale = 1.0;
    int i;
    const double ln2 = 0.69314718055994530942;

    if (x > 100.0) return 1.2676506002282294e30;
    if (x < -100.0) return 0.0;

    k = (int32_t)x;
    if ((double)k > x) {
        k--;
    }
    f = x - (double)k;
    if (f > 0.5) {
        f -= 1.0;
        k++;
    }

    y = f * ln2;
    term = 1.0;
    {
        double sum = 1.0;
        for (i = 1; i <= 14; i++) {
            term = (term * y) / (double)i;
            sum += term;
        }
        if (k >= 0) {
            for (i = 0; i < k; i++) scale *= 2.0;
        } else {
            for (i = 0; i < -k; i++) scale *= 0.5;
        }
        return sum * scale;
    }
}

static double dm_log2(double x) {
    int32_t k = 0;
    double m;
    double u;
    double u2;
    double pow_u;
    double sum = 0.0;
    int i;
    const double inv_ln2 = 1.44269504088896340736;

    if (x <= 0.0) {
        return -1000.0;
    }
    m = x;
    while (m >= 2.0) {
        m *= 0.5;
        k++;
    }
    while (m < 1.0) {
        m *= 2.0;
        k--;
    }
    /* Map m in [1, 2) near 1 via sqrt(2) split for fast convergence. */
    if (m > 1.41421356237309504880) {
        m *= 0.5;
        k++;
    }
    u = (m - 1.0) / (m + 1.0);
    u2 = u * u;
    pow_u = u;
    for (i = 1; i <= 15; i += 2) {
        sum += pow_u / (double)i;
        pow_u *= u2;
    }
    return (double)k + (2.0 * sum * inv_ln2);
}

WASM_EXPORT double dmusic_cents_to_ratio(int32_t cents) {
    return dm_exp2((double)cents / 1200.0);
}

WASM_EXPORT double dmusic_note_to_hz(double midi_note) {
    return 440.0 * dm_exp2((midi_note - 69.0) / 12.0);
}

WASM_EXPORT double dmusic_note_byte_to_hz(BYTE midi_note, int32_t fine_tune_cents) {
    double n = (double)midi_note + ((double)fine_tune_cents / 100.0);
    return 440.0 * dm_exp2((n - 69.0) / 12.0);
}

WASM_EXPORT double dmusic_hz_to_note(double hz) {
    if (hz <= 0.0) {
        return -1.0;
    }
    return 69.0 + 12.0 * dm_log2(hz / 440.0);
}
