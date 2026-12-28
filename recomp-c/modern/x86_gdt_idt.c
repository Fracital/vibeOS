/*
 * Standalone freestanding wasm32 x86 / x86-64 GDT, LDT, IDT, and TSS
 * segment & interrupt-gate descriptor encoder/decoder and privilege checker.
 *
 * Specifications & origins:
 *   - rust/crates/vibe-cpu/src/system.rs (Descriptor::parse, attr layout)
 *   - rust/crates/vibe-cpu/src/sysexec.rs (fetch_desc, segment load checks)
 *   - rust/crates/vibe-cpu/src/sysint.rs (call_gate, check_return_cs, IDT)
 *   - Intel 64 and IA-32 Architectures Software Developer's Manual, Vol. 3A:
 *       Chapter 3  Protected-Mode Memory Management (selectors, descriptors)
 *       Chapter 5  Protection (privilege checks, call gates, conforming code)
 *       Chapter 6  Interrupt and Exception Handling (8-byte & 16-byte IDT gates)
 *       Chapter 7  Task Management (TSS32 / TSS64 / LDT descriptors)
 *
 * Build constraints:
 *   - Freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp emitted (-fno-builtin + volatile loops).
 *   - All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 *   - Plain ASCII only.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;
typedef int32_t  INT32;

/* ---- Module constants & static buffers ---- */

#define GDT_MODULE_VERSION      0x00010000u
#define GDT_IO_BUF_CAP          1024u

static BYTE g_in_buf[GDT_IO_BUF_CAP];
static BYTE g_out_buf[GDT_IO_BUF_CAP];

/*
 * Decoded 8-byte segment descriptor layout (24 bytes in g_out_buf):
 *   0..3   : base_lo  (u32)
 *   4..7   : base_hi  (u32, always 0 for 8-byte descriptors)
 *   8..11  : limit_eff (u32, scaled by 4096 | 0xFFF when G=1)
 *   12..15 : limit_raw (u32, 20-bit raw field)
 *   16..17 : attr      (u16, access byte in 0..7, AVL/L/DB/G in 8..11)
 *   18     : access    (u8, type[3:0] | S[4] | DPL[6:5] | P[7])
 *   19     : flags     (u8, AVL[0] | L[1] | DB[2] | G[3])
 *   20     : type      (u8, 0..15)
 *   21     : s         (u8, 0 or 1)
 *   22     : dpl       (u8, 0..3)
 *   23     : present   (u8, 0 or 1)
 *
 * Decoded 16-byte system descriptor layout (28 bytes in g_out_buf):
 *   0..23  : same as 8-byte layout, with base_hi = bytes 8..11 of raw desc
 *   24..27 : reserved  (u32, bytes 12..15 of raw desc; must be 0 on x64)
 *
 * Decoded IDT/Call gate layout (24 bytes in g_out_buf):
 *   0..3   : offset_lo (u32)
 *   4..7   : offset_hi (u32, always 0 for 8-byte gates)
 *   8..9   : selector  (u16)
 *   10     : ist_or_params (u8, IST[2:0] for x64, param_count[4:0] for 32-bit call gate)
 *   11     : type      (u8, 0..15)
 *   12     : dpl       (u8, 0..3)
 *   13     : present   (u8, 0 or 1)
 *   14     : s         (u8, 0 or 1; valid gates have S=0)
 *   15     : is_x64    (u8, 0 or 1)
 *   16..19 : reserved_lo (u32; byte 4 bits 7..3 for x64, or byte 4 bits 7..5 for call gate)
 *   20..23 : reserved_hi (u32; bytes 12..15 for x64, 0 for x86)
 *
 * Privilege check result layout (16 bytes in g_out_buf):
 *   0..3   : status    (i32, 0=OK, positive=fault vector, negative=arg error)
 *   4..7   : err_code  (u32, x86 error code when status > 0)
 *   8      : new_cpl   (u8, resulting CPL on OK)
 *   9      : priv_chg  (u8, 1 if CPL changes, else 0)
 *   10     : is_gate   (u8, 1 if dispatched via call/interrupt gate)
 *   11     : reserved  (u8)
 *   12..15 : target_sel (u32, effective code selector)
 */

#define GDT_DESC_OUT_SIZE       24u
#define GDT_SYS16_OUT_SIZE      28u
#define GDT_GATE_OUT_SIZE       24u
#define GDT_CHK_OUT_SIZE        16u

/* ---- Attribute bit layout (matches vibe-cpu/src/system.rs) ---- */

#define ATTR_ACCESSED           (1u << 0)
#define ATTR_RW                 (1u << 1) /* readable for code, writable for data */
#define ATTR_DC                 (1u << 2) /* conforming for code, expand-down for data */
#define ATTR_CODE               (1u << 3)
#define ATTR_S                  (1u << 4) /* 1 = code/data, 0 = system */
#define ATTR_DPL_SHIFT          5u
#define ATTR_DPL_MASK           (3u << 5)
#define ATTR_P                  (1u << 7)
#define ATTR_AVL                (1u << 8)
#define ATTR_L                  (1u << 9)
#define ATTR_DB                 (1u << 10)
#define ATTR_G                  (1u << 11)

/* ---- System descriptor / gate types (S = 0) ---- */

#define SYS_TYPE_RESERVED_0     0x0u
#define SYS_TYPE_TSS16_AVAIL    0x1u
#define SYS_TYPE_LDT            0x2u
#define SYS_TYPE_TSS16_BUSY     0x3u
#define SYS_TYPE_CALL_GATE16    0x4u
#define SYS_TYPE_TASK_GATE      0x5u
#define SYS_TYPE_INT_GATE16     0x6u
#define SYS_TYPE_TRAP_GATE16    0x7u
#define SYS_TYPE_RESERVED_8     0x8u
#define SYS_TYPE_TSS32_AVAIL    0x9u /* also TSS64 available in IA-32e mode */
#define SYS_TYPE_RESERVED_A     0xAu
#define SYS_TYPE_TSS32_BUSY     0xBu /* also TSS64 busy in IA-32e mode */
#define SYS_TYPE_CALL_GATE32    0xCu /* also 64-bit call gate in IA-32e mode */
#define SYS_TYPE_RESERVED_D     0xDu
#define SYS_TYPE_INT_GATE32     0xEu /* also 64-bit interrupt gate in IA-32e mode */
#define SYS_TYPE_TRAP_GATE32    0xFu /* also 64-bit trap gate in IA-32e mode */

/* ---- Fault / status codes ---- */

#define GDT_CHK_OK              0
#define GDT_CHK_NP              11  /* #NP Segment Not Present */
#define GDT_CHK_SS              12  /* #SS Stack-Segment Fault */
#define GDT_CHK_GP              13  /* #GP General Protection Fault */
#define GDT_ERR_PARAM           (-1)
#define GDT_ERR_RESERVED        (-2)
#define GDT_ERR_BAD_TYPE        (-3)
#define GDT_ERR_BOUNDS          (-4)
#define GDT_ERR_NONCANON        (-5)

/* ---- Minimum TSS limits (Intel SDM Vol. 3A 7.2.1 & 7.7) ---- */

#define TSS16_MIN_LIMIT         0x2Bu  /* 43 bytes */
#define TSS32_MIN_LIMIT         0x67u  /* 103 bytes */
#define TSS64_MIN_LIMIT         0x67u  /* 103 bytes */

/* ---- Freestanding memory helpers ---- */

INTERNAL void mem_zero(BYTE *dst, DWORD n) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

INTERNAL void wr_u16_le(BYTE *p, WORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
}

INTERNAL void wr_u32_le(BYTE *p, DWORD v) {
    p[0] = (BYTE)(v & 0xFFu);
    p[1] = (BYTE)((v >> 8) & 0xFFu);
    p[2] = (BYTE)((v >> 16) & 0xFFu);
    p[3] = (BYTE)((v >> 24) & 0xFFu);
}

INTERNAL DWORD rd_u32_le(const BYTE *p) {
    return (DWORD)p[0]
         | ((DWORD)p[1] << 8)
         | ((DWORD)p[2] << 16)
         | ((DWORD)p[3] << 24);
}

INTERNAL WORD rd_u16_le(const BYTE *p) {
    return (WORD)((WORD)p[0] | ((WORD)p[1] << 8));
}

/* ---- Module & buffer exports ---- */

WASM_EXPORT DWORD gdt_version(void) {
    return GDT_MODULE_VERSION;
}

WASM_EXPORT DWORD gdt_in_ptr(void) {
    return (DWORD)(uintptr_t)g_in_buf;
}

WASM_EXPORT DWORD gdt_in_cap(void) {
    return GDT_IO_BUF_CAP;
}

WASM_EXPORT DWORD gdt_out_ptr(void) {
    return (DWORD)(uintptr_t)g_out_buf;
}

WASM_EXPORT DWORD gdt_out_cap(void) {
    return GDT_IO_BUF_CAP;
}

WASM_EXPORT void gdt_clear_buffers(void) {
    mem_zero(g_in_buf, GDT_IO_BUF_CAP);
    mem_zero(g_out_buf, GDT_IO_BUF_CAP);
}

/* ---- 1. Segment selector pack / unpack ---- */

WASM_EXPORT WORD gdt_sel_pack(DWORD index, BYTE ti, BYTE rpl) {
    return (WORD)(((index & 0x1FFFu) << 3)
                | ((DWORD)(ti & 1u) << 2)
                | (DWORD)(rpl & 3u));
}

WASM_EXPORT DWORD gdt_sel_index(WORD sel) {
    return (DWORD)((sel >> 3) & 0x1FFFu);
}

WASM_EXPORT BYTE gdt_sel_ti(WORD sel) {
    return (BYTE)((sel >> 2) & 1u);
}

WASM_EXPORT BYTE gdt_sel_rpl(WORD sel) {
    return (BYTE)(sel & 3u);
}

WASM_EXPORT BYTE gdt_sel_is_null(WORD sel) {
    /* Index 0 in GDT (TI = 0) is the null selector regardless of RPL. */
    return (BYTE)((sel & 0xFFFCu) == 0u ? 1u : 0u);
}

WASM_EXPORT DWORD gdt_sel_offset(WORD sel) {
    return (DWORD)(sel & 0xFFF8u);
}

WASM_EXPORT BYTE gdt_sel_in_bounds(WORD sel, DWORD table_limit, BYTE need_16byte) {
    DWORD off = (DWORD)(sel & 0xFFF8u);
    DWORD width = need_16byte ? 15u : 7u;
    if (width > table_limit) {
        return 0u;
    }
    return (BYTE)(off <= (table_limit - width) ? 1u : 0u);
}

WASM_EXPORT WORD gdt_sel_error_code(WORD sel, BYTE is_idt, BYTE is_ext) {
    WORD code = (WORD)(sel & 0xFFF8u);
    if (is_idt) {
        code |= 0x2u;
    } else if (sel & 0x4u) {
        code |= 0x4u;
    }
    if (is_ext) {
        code |= 0x1u;
    }
    return code;
}

/* ---- 2. Canonical address helper (48-bit x86-64) ---- */

WASM_EXPORT BYTE gdt_is_canonical_x64(DWORD lo, DWORD hi) {
    DWORD sign = (hi >> 15) & 1u;
    (void)lo;
    if (sign) {
        return (BYTE)((hi & 0xFFFF8000u) == 0xFFFF8000u ? 1u : 0u);
    }
    return (BYTE)((hi & 0xFFFF8000u) == 0u ? 1u : 0u);
}

/* ---- 3. 8-byte legacy/compat segment descriptor encode/decode ---- */

INTERNAL WORD desc8_extract_attr(DWORD lo, DWORD hi) {
    (void)lo;
    return (WORD)(((hi >> 8) & 0xFFu) | (((hi >> 20) & 0xFu) << 8));
}

INTERNAL DWORD desc8_extract_base(DWORD lo, DWORD hi) {
    return (lo >> 16)
         | ((hi & 0xFFu) << 16)
         | (hi & 0xFF000000u);
}

INTERNAL DWORD desc8_extract_limit_raw(DWORD lo, DWORD hi) {
    return (lo & 0xFFFFu) | (hi & 0x000F0000u);
}

INTERNAL DWORD desc8_effective_limit(DWORD limit_raw, WORD attr) {
    if (attr & ATTR_G) {
        return ((limit_raw & 0xFFFFFu) << 12) | 0xFFFu;
    }
    return limit_raw & 0xFFFFFu;
}

WASM_EXPORT DWORD gdt_desc8_lo(DWORD base, DWORD limit20) {
    return (limit20 & 0xFFFFu) | ((base & 0xFFFFu) << 16);
}

WASM_EXPORT DWORD gdt_desc8_hi(DWORD base, DWORD limit20, BYTE access, BYTE flags) {
    return ((base >> 16) & 0xFFu)
         | ((DWORD)access << 8)
         | (limit20 & 0x000F0000u)
         | ((DWORD)(flags & 0xFu) << 20)
         | (base & 0xFF000000u);
}

WASM_EXPORT BYTE gdt_desc8_make_access(BYTE type, BYTE s, BYTE dpl, BYTE present) {
    return (BYTE)((type & 0xFu)
                | ((s & 1u) << 4)
                | ((dpl & 3u) << 5)
                | ((present & 1u) << 7));
}

WASM_EXPORT BYTE gdt_desc8_make_flags(BYTE avl, BYTE is_long, BYTE is_db, BYTE is_gran) {
    return (BYTE)((avl & 1u)
                | ((is_long & 1u) << 1)
                | ((is_db & 1u) << 2)
                | ((is_gran & 1u) << 3));
}

WASM_EXPORT DWORD gdt_desc8_encode(DWORD base, DWORD limit20, BYTE access, BYTE flags) {
    DWORD lo = gdt_desc8_lo(base, limit20);
    DWORD hi = gdt_desc8_hi(base, limit20, access, flags);
    wr_u32_le(g_out_buf, lo);
    wr_u32_le(g_out_buf + 4, hi);
    return 8u;
}

WASM_EXPORT DWORD gdt_desc8_encode_attr(DWORD base, DWORD limit20, WORD attr) {
    BYTE access = (BYTE)(attr & 0xFFu);
    BYTE flags  = (BYTE)((attr >> 8) & 0xFu);
    return gdt_desc8_encode(base, limit20, access, flags);
}

INTERNAL void write_decoded_desc8(DWORD lo, DWORD hi, DWORD base_hi) {
    DWORD base = desc8_extract_base(lo, hi);
    DWORD limit_raw = desc8_extract_limit_raw(lo, hi);
    WORD attr = desc8_extract_attr(lo, hi);
    DWORD limit_eff = desc8_effective_limit(limit_raw, attr);
    BYTE access = (BYTE)(attr & 0xFFu);
    BYTE flags  = (BYTE)((attr >> 8) & 0xFu);

    wr_u32_le(g_out_buf + 0, base);
    wr_u32_le(g_out_buf + 4, base_hi);
    wr_u32_le(g_out_buf + 8, limit_eff);
    wr_u32_le(g_out_buf + 12, limit_raw);
    wr_u16_le(g_out_buf + 16, attr);
    g_out_buf[18] = access;
    g_out_buf[19] = flags;
    g_out_buf[20] = (BYTE)(access & 0xFu);
    g_out_buf[21] = (BYTE)((access >> 4) & 1u);
    g_out_buf[22] = (BYTE)((access >> 5) & 3u);
    g_out_buf[23] = (BYTE)((access >> 7) & 1u);
}

WASM_EXPORT DWORD gdt_desc8_decode(DWORD lo, DWORD hi) {
    write_decoded_desc8(lo, hi, 0u);
    return GDT_DESC_OUT_SIZE;
}

WASM_EXPORT DWORD gdt_desc8_decode_buf(void) {
    DWORD lo = rd_u32_le(g_in_buf);
    DWORD hi = rd_u32_le(g_in_buf + 4);
    write_decoded_desc8(lo, hi, 0u);
    return GDT_DESC_OUT_SIZE;
}

WASM_EXPORT DWORD gdt_desc8_base(DWORD lo, DWORD hi) {
    return desc8_extract_base(lo, hi);
}

WASM_EXPORT DWORD gdt_desc8_limit_raw(DWORD lo, DWORD hi) {
    return desc8_extract_limit_raw(lo, hi);
}

WASM_EXPORT DWORD gdt_desc8_limit_eff(DWORD lo, DWORD hi) {
    WORD attr = desc8_extract_attr(lo, hi);
    return desc8_effective_limit(desc8_extract_limit_raw(lo, hi), attr);
}

WASM_EXPORT WORD gdt_desc8_attr(DWORD lo, DWORD hi) {
    return desc8_extract_attr(lo, hi);
}

WASM_EXPORT DWORD gdt_desc8_set_accessed(DWORD hi) {
    /* Bit 8 of hi dword is the Accessed (A) bit in byte 5. */
    return hi | 0x00000100u;
}

/* ---- Attribute predicates ---- */

WASM_EXPORT BYTE gdt_attr_present(WORD attr) {
    return (BYTE)((attr & ATTR_P) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_dpl(WORD attr) {
    return (BYTE)((attr >> ATTR_DPL_SHIFT) & 3u);
}

WASM_EXPORT BYTE gdt_attr_is_segment(WORD attr) {
    return (BYTE)((attr & ATTR_S) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_type(WORD attr) {
    return (BYTE)(attr & 0xFu);
}

WASM_EXPORT BYTE gdt_attr_is_code(WORD attr) {
    return (BYTE)(((attr & ATTR_S) && (attr & ATTR_CODE)) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_is_data(WORD attr) {
    return (BYTE)(((attr & ATTR_S) && !(attr & ATTR_CODE)) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_conforming(WORD attr) {
    return (BYTE)((gdt_attr_is_code(attr) && (attr & ATTR_DC)) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_expand_down(WORD attr) {
    return (BYTE)((gdt_attr_is_data(attr) && (attr & ATTR_DC)) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_readable(WORD attr) {
    if (!gdt_attr_is_code(attr)) {
        return 1u;
    }
    return (BYTE)((attr & ATTR_RW) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_writable_data(WORD attr) {
    return (BYTE)((gdt_attr_is_data(attr) && (attr & ATTR_RW)) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_accessed(WORD attr) {
    return (BYTE)((attr & ATTR_ACCESSED) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_avl(WORD attr) {
    return (BYTE)((attr & ATTR_AVL) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_is_long(WORD attr) {
    return (BYTE)((attr & ATTR_L) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_is_db(WORD attr) {
    return (BYTE)((attr & ATTR_DB) ? 1u : 0u);
}

WASM_EXPORT BYTE gdt_attr_is_gran(WORD attr) {
    return (BYTE)((attr & ATTR_G) ? 1u : 0u);
}

/* Check whether an access [offset, offset + size - 1] fits a segment limit. */
WASM_EXPORT BYTE gdt_limit_check(DWORD limit_eff, BYTE expand_down, BYTE is_big,
                                 DWORD offset, DWORD size) {
    DWORD last;
    if (size == 0u) {
        return 1u;
    }
    if (offset > (0xFFFFFFFFu - (size - 1u))) {
        return 0u;
    }
    last = offset + (size - 1u);
    if (!expand_down) {
        return (BYTE)(last <= limit_eff ? 1u : 0u);
    } else {
        DWORD upper = is_big ? 0xFFFFFFFFu : 0xFFFFu;
        return (BYTE)((offset > limit_eff && last <= upper) ? 1u : 0u);
    }
}

/* Build canonical flat descriptors into g_out_buf (8 bytes). */
WASM_EXPORT DWORD gdt_build_flat_desc(BYTE kind, BYTE dpl) {
    DWORD limit = 0xFFFFFu;
    BYTE access;
    BYTE flags;
    dpl &= 3u;
    switch (kind) {
        case 0: /* Null descriptor */
            return gdt_desc8_encode(0u, 0u, 0u, 0u);
        case 1: /* 32-bit flat code (rx) */
            access = gdt_desc8_make_access(0xAu, 1u, dpl, 1u);
            flags  = gdt_desc8_make_flags(0u, 0u, 1u, 1u);
            return gdt_desc8_encode(0u, limit, access, flags);
        case 2: /* 32-bit flat data (rw) */
            access = gdt_desc8_make_access(0x2u, 1u, dpl, 1u);
            flags  = gdt_desc8_make_flags(0u, 0u, 1u, 1u);
            return gdt_desc8_encode(0u, limit, access, flags);
        case 3: /* 64-bit code (L=1, D/B=0) */
            access = gdt_desc8_make_access(0xAu, 1u, dpl, 1u);
            flags  = gdt_desc8_make_flags(0u, 1u, 0u, 1u);
            return gdt_desc8_encode(0u, limit, access, flags);
        case 4: /* 64-bit data (rw) */
            access = gdt_desc8_make_access(0x2u, 1u, dpl, 1u);
            flags  = gdt_desc8_make_flags(0u, 0u, 0u, 1u);
            return gdt_desc8_encode(0u, limit, access, flags);
        case 5: /* 16-bit code (rx) */
            access = gdt_desc8_make_access(0xAu, 1u, dpl, 1u);
            flags  = gdt_desc8_make_flags(0u, 0u, 0u, 0u);
            return gdt_desc8_encode(0u, 0xFFFFu, access, flags);
        case 6: /* 16-bit data (rw) */
            access = gdt_desc8_make_access(0x2u, 1u, dpl, 1u);
            flags  = gdt_desc8_make_flags(0u, 0u, 0u, 0u);
            return gdt_desc8_encode(0u, 0xFFFFu, access, flags);
        default:
            return 0u;
    }
}

/* ---- 4. 16-byte x64 system descriptor (TSS64 / LDT64) ---- */

WASM_EXPORT DWORD gdt_sys16_encode(DWORD base_lo, DWORD base_hi, DWORD limit20,
                                   BYTE sys_type, BYTE dpl, BYTE present,
                                   BYTE avl, BYTE is_gran) {
    BYTE access = gdt_desc8_make_access(sys_type & 0xFu, 0u, dpl, present);
    BYTE flags  = gdt_desc8_make_flags(avl, 0u, 0u, is_gran);
    DWORD lo = gdt_desc8_lo(base_lo, limit20);
    DWORD hi = gdt_desc8_hi(base_lo, limit20, access, flags);
    wr_u32_le(g_out_buf + 0, lo);
    wr_u32_le(g_out_buf + 4, hi);
    wr_u32_le(g_out_buf + 8, base_hi);
    wr_u32_le(g_out_buf + 12, 0u);
    return 16u;
}

WASM_EXPORT INT32 gdt_sys16_decode(DWORD w0, DWORD w1, DWORD w2, DWORD w3) {
    WORD attr;
    BYTE type;
    write_decoded_desc8(w0, w1, w2);
    wr_u32_le(g_out_buf + 24, w3);
    attr = desc8_extract_attr(w0, w1);
    type = (BYTE)(attr & 0xFu);
    if ((attr & ATTR_S) != 0u) {
        return GDT_ERR_BAD_TYPE;
    }
    if (type != SYS_TYPE_LDT &&
        type != SYS_TYPE_TSS32_AVAIL &&
        type != SYS_TYPE_TSS32_BUSY) {
        return GDT_ERR_BAD_TYPE;
    }
    if ((w3 & 0x00001F00u) != 0u) {
        /* Intel SDM Vol. 3A 3.5.2 / 7.2.3: bits 12:8 of dword 3 must be 0. */
        return GDT_ERR_RESERVED;
    }
    if (w3 != 0u) {
        return GDT_ERR_RESERVED;
    }
    if (!gdt_is_canonical_x64(desc8_extract_base(w0, w1), w2)) {
        return GDT_ERR_NONCANON;
    }
    return GDT_CHK_OK;
}

WASM_EXPORT INT32 gdt_sys16_decode_buf(void) {
    DWORD w0 = rd_u32_le(g_in_buf + 0);
    DWORD w1 = rd_u32_le(g_in_buf + 4);
    DWORD w2 = rd_u32_le(g_in_buf + 8);
    DWORD w3 = rd_u32_le(g_in_buf + 12);
    return gdt_sys16_decode(w0, w1, w2, w3);
}

/* ---- 5. 8-byte x86 & 16-byte x64 IDT / Call / Task gate descriptors ---- */

WASM_EXPORT DWORD idt_gate8_encode(WORD selector, DWORD offset, BYTE gate_type,
                                   BYTE dpl, BYTE present, BYTE params) {
    DWORD lo;
    DWORD hi;
    BYTE type_attr = gdt_desc8_make_access(gate_type & 0xFu, 0u, dpl, present);
    if ((gate_type & 0xFu) == SYS_TYPE_TASK_GATE) {
        offset = 0u;
        params = 0u;
    } else if ((gate_type & 0xFu) == SYS_TYPE_CALL_GATE16 ||
               (gate_type & 0xFu) == SYS_TYPE_CALL_GATE32) {
        params &= 0x1Fu;
    } else {
        params = 0u;
    }
    lo = (offset & 0xFFFFu) | ((DWORD)selector << 16);
    hi = (DWORD)params
       | ((DWORD)type_attr << 8)
       | (offset & 0xFFFF0000u);
    wr_u32_le(g_out_buf + 0, lo);
    wr_u32_le(g_out_buf + 4, hi);
    return 8u;
}

WASM_EXPORT INT32 idt_gate8_decode(DWORD lo, DWORD hi) {
    DWORD offset = (lo & 0xFFFFu) | (hi & 0xFFFF0000u);
    WORD selector = (WORD)(lo >> 16);
    BYTE param_byte = (BYTE)(hi & 0xFFu);
    BYTE type_attr = (BYTE)((hi >> 8) & 0xFFu);
    BYTE type = (BYTE)(type_attr & 0xFu);
    BYTE s = (BYTE)((type_attr >> 4) & 1u);
    BYTE dpl = (BYTE)((type_attr >> 5) & 3u);
    BYTE present = (BYTE)((type_attr >> 7) & 1u);
    BYTE params = (BYTE)(param_byte & 0x1Fu);
    DWORD reserved = (DWORD)(param_byte & 0xE0u);

    wr_u32_le(g_out_buf + 0, offset);
    wr_u32_le(g_out_buf + 4, 0u);
    wr_u16_le(g_out_buf + 8, selector);
    g_out_buf[10] = params;
    g_out_buf[11] = type;
    g_out_buf[12] = dpl;
    g_out_buf[13] = present;
    g_out_buf[14] = s;
    g_out_buf[15] = 0u;
    wr_u32_le(g_out_buf + 16, reserved);
    wr_u32_le(g_out_buf + 20, 0u);

    if (s != 0u) {
        return GDT_ERR_BAD_TYPE;
    }
    switch (type) {
        case SYS_TYPE_CALL_GATE16:
        case SYS_TYPE_TASK_GATE:
        case SYS_TYPE_INT_GATE16:
        case SYS_TYPE_TRAP_GATE16:
        case SYS_TYPE_CALL_GATE32:
        case SYS_TYPE_INT_GATE32:
        case SYS_TYPE_TRAP_GATE32:
            return GDT_CHK_OK;
        default:
            return GDT_ERR_BAD_TYPE;
    }
}

WASM_EXPORT INT32 idt_gate8_decode_buf(void) {
    DWORD lo = rd_u32_le(g_in_buf + 0);
    DWORD hi = rd_u32_le(g_in_buf + 4);
    return idt_gate8_decode(lo, hi);
}

WASM_EXPORT DWORD idt_gate16_encode(WORD selector, DWORD offset_lo, DWORD offset_hi,
                                    BYTE ist, BYTE gate_type, BYTE dpl, BYTE present) {
    BYTE type_attr = gdt_desc8_make_access(gate_type & 0xFu, 0u, dpl, present);
    BYTE ist_field = (gate_type == SYS_TYPE_CALL_GATE32) ? 0u : (BYTE)(ist & 7u);
    DWORD w0 = (offset_lo & 0xFFFFu) | ((DWORD)selector << 16);
    DWORD w1 = (DWORD)ist_field
             | ((DWORD)type_attr << 8)
             | (offset_lo & 0xFFFF0000u);
    wr_u32_le(g_out_buf + 0, w0);
    wr_u32_le(g_out_buf + 4, w1);
    wr_u32_le(g_out_buf + 8, offset_hi);
    wr_u32_le(g_out_buf + 12, 0u);
    return 16u;
}

WASM_EXPORT INT32 idt_gate16_decode(DWORD w0, DWORD w1, DWORD w2, DWORD w3) {
    DWORD offset_lo = (w0 & 0xFFFFu) | (w1 & 0xFFFF0000u);
    DWORD offset_hi = w2;
    WORD selector = (WORD)(w0 >> 16);
    BYTE ist_byte = (BYTE)(w1 & 0xFFu);
    BYTE type_attr = (BYTE)((w1 >> 8) & 0xFFu);
    BYTE type = (BYTE)(type_attr & 0xFu);
    BYTE s = (BYTE)((type_attr >> 4) & 1u);
    BYTE dpl = (BYTE)((type_attr >> 5) & 3u);
    BYTE present = (BYTE)((type_attr >> 7) & 1u);
    BYTE ist = (BYTE)(ist_byte & 7u);
    DWORD reserved_lo = (DWORD)(ist_byte & 0xF8u);

    wr_u32_le(g_out_buf + 0, offset_lo);
    wr_u32_le(g_out_buf + 4, offset_hi);
    wr_u16_le(g_out_buf + 8, selector);
    g_out_buf[10] = ist;
    g_out_buf[11] = type;
    g_out_buf[12] = dpl;
    g_out_buf[13] = present;
    g_out_buf[14] = s;
    g_out_buf[15] = 1u;
    wr_u32_le(g_out_buf + 16, reserved_lo);
    wr_u32_le(g_out_buf + 20, w3);

    if (s != 0u) {
        return GDT_ERR_BAD_TYPE;
    }
    if (type != SYS_TYPE_CALL_GATE32 &&
        type != SYS_TYPE_INT_GATE32 &&
        type != SYS_TYPE_TRAP_GATE32) {
        return GDT_ERR_BAD_TYPE;
    }
    if (type == SYS_TYPE_CALL_GATE32 && ist_byte != 0u) {
        return GDT_ERR_RESERVED;
    }
    if (type != SYS_TYPE_CALL_GATE32 && reserved_lo != 0u) {
        return GDT_ERR_RESERVED;
    }
    if (w3 != 0u) {
        return GDT_ERR_RESERVED;
    }
    if (!gdt_is_canonical_x64(offset_lo, offset_hi)) {
        return GDT_ERR_NONCANON;
    }
    return GDT_CHK_OK;
}

WASM_EXPORT INT32 idt_gate16_decode_buf(void) {
    DWORD w0 = rd_u32_le(g_in_buf + 0);
    DWORD w1 = rd_u32_le(g_in_buf + 4);
    DWORD w2 = rd_u32_le(g_in_buf + 8);
    DWORD w3 = rd_u32_le(g_in_buf + 12);
    return idt_gate16_decode(w0, w1, w2, w3);
}

WASM_EXPORT BYTE idt_gate_is_interrupt(BYTE type) {
    type &= 0xFu;
    return (BYTE)((type == SYS_TYPE_INT_GATE16 || type == SYS_TYPE_INT_GATE32) ? 1u : 0u);
}

WASM_EXPORT BYTE idt_gate_is_trap(BYTE type) {
    type &= 0xFu;
    return (BYTE)((type == SYS_TYPE_TRAP_GATE16 || type == SYS_TYPE_TRAP_GATE32) ? 1u : 0u);
}

WASM_EXPORT BYTE idt_gate_is_task(BYTE type) {
    return (BYTE)(((type & 0xFu) == SYS_TYPE_TASK_GATE) ? 1u : 0u);
}

WASM_EXPORT BYTE idt_gate_is_call(BYTE type) {
    type &= 0xFu;
    return (BYTE)((type == SYS_TYPE_CALL_GATE16 || type == SYS_TYPE_CALL_GATE32) ? 1u : 0u);
}

WASM_EXPORT BYTE idt_gate_is_32bit(BYTE type) {
    type &= 0xFu;
    return (BYTE)((type == SYS_TYPE_CALL_GATE32 ||
                   type == SYS_TYPE_INT_GATE32  ||
                   type == SYS_TYPE_TRAP_GATE32) ? 1u : 0u);
}

/* ---- 6. Privilege & segment-load / far-call / IRET / IDT checks ---- */

INTERNAL INT32 write_check_result(INT32 status, DWORD err_code, BYTE new_cpl,
                                  BYTE priv_chg, BYTE is_gate, WORD target_sel) {
    wr_u32_le(g_out_buf + 0, (DWORD)status);
    wr_u32_le(g_out_buf + 4, err_code);
    g_out_buf[8] = new_cpl;
    g_out_buf[9] = priv_chg;
    g_out_buf[10] = is_gate;
    g_out_buf[11] = 0u;
    wr_u32_le(g_out_buf + 12, (DWORD)target_sel);
    return status;
}

/* Check loading DS, ES, FS, or GS. */
WASM_EXPORT INT32 gdt_check_data_load(WORD sel, DWORD desc_lo, DWORD desc_hi, BYTE cpl) {
    WORD attr;
    BYTE rpl;
    BYTE dpl;
    cpl &= 3u;
    if (gdt_sel_is_null(sel)) {
        return write_check_result(GDT_CHK_OK, 0u, cpl, 0u, 0u, sel);
    }
    attr = desc8_extract_attr(desc_lo, desc_hi);
    rpl = gdt_sel_rpl(sel);
    dpl = gdt_attr_dpl(attr);
    /* Must be a code/data segment (S=1) and not execute-only code. */
    if (!gdt_attr_is_segment(attr) || !gdt_attr_readable(attr)) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), cpl, 0u, 0u, sel);
    }
    /* For data or non-conforming code, DPL must be >= max(CPL, RPL). */
    if (!gdt_attr_conforming(attr)) {
        BYTE eff = (cpl > rpl) ? cpl : rpl;
        if (eff > dpl) {
            return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), cpl, 0u, 0u, sel);
        }
    }
    if (!gdt_attr_present(attr)) {
        return write_check_result(GDT_CHK_NP, gdt_sel_error_code(sel, 0u, 0u), cpl, 0u, 0u, sel);
    }
    return write_check_result(GDT_CHK_OK, 0u, cpl, 0u, 0u, sel);
}

/* Check loading SS (legacy, compat, or 64-bit mode). */
WASM_EXPORT INT32 gdt_check_ss_load_ex(WORD sel, DWORD desc_lo, DWORD desc_hi,
                                       BYTE cpl, BYTE is_x64) {
    WORD attr;
    BYTE rpl;
    BYTE dpl;
    cpl &= 3u;
    if (gdt_sel_is_null(sel)) {
        /* In 64-bit mode, loading null SS is allowed when CPL < 3 (not on IRET/sysret to ring 3). */
        if (is_x64 && cpl < 3u && gdt_sel_rpl(sel) == cpl) {
            return write_check_result(GDT_CHK_OK, 0u, cpl, 0u, 0u, sel);
        }
        return write_check_result(GDT_CHK_GP, 0u, cpl, 0u, 0u, sel);
    }
    attr = desc8_extract_attr(desc_lo, desc_hi);
    rpl = gdt_sel_rpl(sel);
    dpl = gdt_attr_dpl(attr);
    if (rpl != cpl || dpl != cpl || !gdt_attr_writable_data(attr)) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), cpl, 0u, 0u, sel);
    }
    if (!gdt_attr_present(attr)) {
        return write_check_result(GDT_CHK_SS, gdt_sel_error_code(sel, 0u, 0u), cpl, 0u, 0u, sel);
    }
    return write_check_result(GDT_CHK_OK, 0u, cpl, 0u, 0u, sel);
}

WASM_EXPORT INT32 gdt_check_ss_load(WORD sel, DWORD desc_lo, DWORD desc_hi, BYTE cpl) {
    return gdt_check_ss_load_ex(sel, desc_lo, desc_hi, cpl, 0u);
}

/* Direct far JMP or far CALL to a code segment descriptor. */
WASM_EXPORT INT32 gdt_check_far_code_ex(WORD sel, DWORD desc_lo, DWORD desc_hi,
                                        BYTE cpl, BYTE is_long_mode) {
    WORD attr;
    BYTE rpl;
    BYTE dpl;
    cpl &= 3u;
    if (gdt_sel_is_null(sel)) {
        return write_check_result(GDT_CHK_GP, 0u, cpl, 0u, 0u, sel);
    }
    attr = desc8_extract_attr(desc_lo, desc_hi);
    rpl = gdt_sel_rpl(sel);
    dpl = gdt_attr_dpl(attr);
    if (!gdt_attr_is_code(attr)) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), cpl, 0u, 0u, sel);
    }
    if (gdt_attr_conforming(attr)) {
        if (dpl > cpl) {
            return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), cpl, 0u, 0u, sel);
        }
    } else {
        if (rpl > cpl || dpl != cpl) {
            return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), cpl, 0u, 0u, sel);
        }
    }
    if (!gdt_attr_present(attr)) {
        return write_check_result(GDT_CHK_NP, gdt_sel_error_code(sel, 0u, 0u), cpl, 0u, 0u, sel);
    }
    /* In IA-32e mode, a code descriptor cannot have both L=1 and D=1. */
    if (is_long_mode && (attr & ATTR_L) && (attr & ATTR_DB)) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), cpl, 0u, 0u, sel);
    }
    return write_check_result(GDT_CHK_OK, 0u, cpl, 0u, 0u, (WORD)((sel & 0xFFFCu) | cpl));
}

WASM_EXPORT INT32 gdt_check_far_call(WORD sel, DWORD desc_lo, DWORD desc_hi, BYTE cpl) {
    return gdt_check_far_code_ex(sel, desc_lo, desc_hi, cpl, 0u);
}

WASM_EXPORT INT32 gdt_check_far_jmp(WORD sel, DWORD desc_lo, DWORD desc_hi, BYTE cpl) {
    return gdt_check_far_code_ex(sel, desc_lo, desc_hi, cpl, 0u);
}

/* Far CALL / JMP through a call gate (16-bit, 32-bit, or 64-bit). */
WASM_EXPORT INT32 gdt_check_call_gate(WORD gate_sel, WORD gate_attr,
                                      WORD target_sel, DWORD target_lo, DWORD target_hi,
                                      BYTE cpl, BYTE is_call) {
    BYTE gate_type = (BYTE)(gate_attr & 0xFu);
    BYTE gate_dpl  = gdt_attr_dpl(gate_attr);
    BYTE gate_rpl  = gdt_sel_rpl(gate_sel);
    BYTE eff_cpl   = (cpl > gate_rpl) ? cpl : gate_rpl;
    WORD t_attr;
    BYTE t_dpl;
    BYTE new_cpl;
    cpl &= 3u;
    eff_cpl &= 3u;

    if ((gate_attr & ATTR_S) != 0u || !idt_gate_is_call(gate_type)) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(gate_sel, 0u, 0u), cpl, 0u, 1u, target_sel);
    }
    if (eff_cpl > gate_dpl) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(gate_sel, 0u, 0u), cpl, 0u, 1u, target_sel);
    }
    if (!gdt_attr_present(gate_attr)) {
        return write_check_result(GDT_CHK_NP, gdt_sel_error_code(gate_sel, 0u, 0u), cpl, 0u, 1u, target_sel);
    }
    if (gdt_sel_is_null(target_sel)) {
        return write_check_result(GDT_CHK_GP, 0u, cpl, 0u, 1u, target_sel);
    }
    t_attr = desc8_extract_attr(target_lo, target_hi);
    if (!gdt_attr_is_code(t_attr)) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(target_sel, 0u, 0u), cpl, 0u, 1u, target_sel);
    }
    t_dpl = gdt_attr_dpl(t_attr);
    if (gdt_attr_conforming(t_attr)) {
        if (t_dpl > cpl) {
            return write_check_result(GDT_CHK_GP, gdt_sel_error_code(target_sel, 0u, 0u), cpl, 0u, 1u, target_sel);
        }
        new_cpl = cpl;
    } else if (is_call) {
        if (t_dpl > cpl) {
            return write_check_result(GDT_CHK_GP, gdt_sel_error_code(target_sel, 0u, 0u), cpl, 0u, 1u, target_sel);
        }
        new_cpl = t_dpl;
    } else {
        /* Far JMP through a call gate cannot change CPL on non-conforming code. */
        if (t_dpl != cpl) {
            return write_check_result(GDT_CHK_GP, gdt_sel_error_code(target_sel, 0u, 0u), cpl, 0u, 1u, target_sel);
        }
        new_cpl = cpl;
    }
    if (!gdt_attr_present(t_attr)) {
        return write_check_result(GDT_CHK_NP, gdt_sel_error_code(target_sel, 0u, 0u), cpl, 0u, 1u, target_sel);
    }
    return write_check_result(GDT_CHK_OK, 0u, new_cpl,
                              (BYTE)(new_cpl != cpl ? 1u : 0u),
                              1u,
                              (WORD)((target_sel & 0xFFFCu) | new_cpl));
}

/* Far RET / IRET return CS privilege check (matches vibe-cpu check_return_cs). */
WASM_EXPORT INT32 gdt_check_iret_cs(WORD cs_sel, DWORD desc_lo, DWORD desc_hi, BYTE current_cpl) {
    WORD attr;
    BYTE rpl;
    BYTE dpl;
    current_cpl &= 3u;
    if (gdt_sel_is_null(cs_sel)) {
        return write_check_result(GDT_CHK_GP, 0u, current_cpl, 0u, 0u, cs_sel);
    }
    rpl = gdt_sel_rpl(cs_sel);
    if (rpl < current_cpl) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(cs_sel, 0u, 0u), current_cpl, 0u, 0u, cs_sel);
    }
    attr = desc8_extract_attr(desc_lo, desc_hi);
    if (!gdt_attr_is_code(attr)) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(cs_sel, 0u, 0u), current_cpl, 0u, 0u, cs_sel);
    }
    dpl = gdt_attr_dpl(attr);
    if (gdt_attr_conforming(attr)) {
        if (dpl > rpl) {
            return write_check_result(GDT_CHK_GP, gdt_sel_error_code(cs_sel, 0u, 0u), current_cpl, 0u, 0u, cs_sel);
        }
    } else {
        if (dpl != rpl) {
            return write_check_result(GDT_CHK_GP, gdt_sel_error_code(cs_sel, 0u, 0u), current_cpl, 0u, 0u, cs_sel);
        }
    }
    if (!gdt_attr_present(attr)) {
        return write_check_result(GDT_CHK_NP, gdt_sel_error_code(cs_sel, 0u, 0u), current_cpl, 0u, 0u, cs_sel);
    }
    return write_check_result(GDT_CHK_OK, 0u, rpl, (BYTE)(rpl != current_cpl ? 1u : 0u), 0u, cs_sel);
}

/* IDT gate dispatch privilege check (software INT n vs hardware/exception). */
WASM_EXPORT INT32 idt_check_gate_access(BYTE vector, WORD gate_attr, BYTE cpl,
                                        BYTE is_soft_int, BYTE is_ext_int) {
    BYTE type = (BYTE)(gate_attr & 0xFu);
    BYTE dpl  = gdt_attr_dpl(gate_attr);
    WORD idt_err = gdt_sel_error_code((WORD)(vector << 3), 1u, is_ext_int ? 1u : 0u);
    cpl &= 3u;

    if ((gate_attr & ATTR_S) != 0u) {
        return write_check_result(GDT_CHK_GP, idt_err, cpl, 0u, 1u, 0u);
    }
    if (type != SYS_TYPE_TASK_GATE &&
        type != SYS_TYPE_INT_GATE16 &&
        type != SYS_TYPE_TRAP_GATE16 &&
        type != SYS_TYPE_INT_GATE32 &&
        type != SYS_TYPE_TRAP_GATE32) {
        return write_check_result(GDT_CHK_GP, idt_err, cpl, 0u, 1u, 0u);
    }
    if (is_soft_int && cpl > dpl) {
        return write_check_result(GDT_CHK_GP, idt_err, cpl, 0u, 1u, 0u);
    }
    if (!gdt_attr_present(gate_attr)) {
        return write_check_result(GDT_CHK_NP, idt_err, cpl, 0u, 1u, 0u);
    }
    return write_check_result(GDT_CHK_OK, 0u, cpl, 0u, 1u, 0u);
}

/* LTR (Load Task Register) descriptor validation. */
WASM_EXPORT INT32 gdt_check_tss_load(WORD sel, DWORD desc_lo, DWORD desc_hi, BYTE is_x64) {
    WORD attr;
    BYTE type;
    DWORD limit_eff;
    DWORD min_limit;
    if (gdt_sel_is_null(sel) || gdt_sel_ti(sel) != 0u) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), 0u, 0u, 0u, sel);
    }
    attr = desc8_extract_attr(desc_lo, desc_hi);
    type = (BYTE)(attr & 0xFu);
    if ((attr & ATTR_S) != 0u) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), 0u, 0u, 0u, sel);
    }
    if (is_x64) {
        if (type != SYS_TYPE_TSS32_AVAIL) {
            return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), 0u, 0u, 0u, sel);
        }
        min_limit = TSS64_MIN_LIMIT;
    } else {
        if (type != SYS_TYPE_TSS16_AVAIL && type != SYS_TYPE_TSS32_AVAIL) {
            return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), 0u, 0u, 0u, sel);
        }
        min_limit = (type == SYS_TYPE_TSS16_AVAIL) ? TSS16_MIN_LIMIT : TSS32_MIN_LIMIT;
    }
    if (!gdt_attr_present(attr)) {
        return write_check_result(GDT_CHK_NP, gdt_sel_error_code(sel, 0u, 0u), 0u, 0u, 0u, sel);
    }
    limit_eff = desc8_effective_limit(desc8_extract_limit_raw(desc_lo, desc_hi), attr);
    if (limit_eff < min_limit) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), 0u, 0u, 0u, sel);
    }
    return write_check_result(GDT_CHK_OK, 0u, 0u, 0u, 0u, sel);
}

/* LLDT (Load Local Descriptor Table Register) descriptor validation. */
WASM_EXPORT INT32 gdt_check_lldt_load(WORD sel, DWORD desc_lo, DWORD desc_hi) {
    WORD attr;
    if (gdt_sel_is_null(sel)) {
        return write_check_result(GDT_CHK_OK, 0u, 0u, 0u, 0u, sel);
    }
    if (gdt_sel_ti(sel) != 0u) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), 0u, 0u, 0u, sel);
    }
    attr = desc8_extract_attr(desc_lo, desc_hi);
    if ((attr & ATTR_S) != 0u || (attr & 0xFu) != SYS_TYPE_LDT) {
        return write_check_result(GDT_CHK_GP, gdt_sel_error_code(sel, 0u, 0u), 0u, 0u, 0u, sel);
    }
    if (!gdt_attr_present(attr)) {
        return write_check_result(GDT_CHK_NP, gdt_sel_error_code(sel, 0u, 0u), 0u, 0u, 0u, sel);
    }
    return write_check_result(GDT_CHK_OK, 0u, 0u, 0u, 0u, sel);
}

/* Mark a TSS descriptor busy bit (type 0x1->0x3 or 0x9->0xB). */
WASM_EXPORT DWORD gdt_tss_set_busy(DWORD hi, BYTE busy) {
    if (busy) {
        return hi | 0x00000200u;
    }
    return hi & ~0x00000200u;
}
