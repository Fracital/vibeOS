/*
 * NT 5.1 (Windows XP SP1) DOS LOADFIX core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origin under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/loadfix/loadfix.asm:
 *       CMDSIZE (94h paras, resident size of command.com),
 *       64 KiB barrier segment (1000h, linear 10000h),
 *       start: paragraph size rounding ((EndProg + 15) >> 4),
 *              below-64K reservation calculation (1000h - CMDSIZE),
 *       Exec_prepare: PSP command line at 81h, skip_white (20h, 09h),
 *              CR (0Dh) empty-parm check, "/?" help switch check,
 *              CmdOpt "/C " (CmdOptLen = 3), CmdParms 128-byte tail buffer,
 *              ExecPath 67-byte COMSPEC buffer,
 *              ExecBlk 14-byte DOS INT 21h AH=4Bh EXEC parameter block,
 *              MyFcb1/MyFcb2 12-byte default blank FCBs (00h + 11 spaces),
 *       find / find_comspec / scasb1 / scasb2: environment variable lookup
 *              with safe handling of zero-length/missing environment block
 *              (addressing the "Bugbug: What if env seg is 0?" comment).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NT 5.1 LOADFIX constants (loadfix.asm) ---- */

#define LOADFIX_PARAGRAPH_SIZE       16u      /* 1 paragraph = 16 bytes */
#define LOADFIX_BARRIER_SEG          0x1000u  /* 64 KiB segment mark */
#define LOADFIX_BARRIER_LINEAR       0x10000u /* 64 KiB linear mark (1000h << 4) */
#define LOADFIX_COM_ORG              0x0100u  /* org 100h (PSP size in bytes) */
#define LOADFIX_PSP_SIZE_BYTES       0x0100u  /* 256-byte PSP */
#define LOADFIX_PSP_SIZE_PARAS       0x0010u  /* 16 paragraphs */
#define LOADFIX_PSP_ENV_SEG_OFF      0x002Cu  /* es:[2Ch] env segment */
#define LOADFIX_PSP_TAIL_LEN_OFF     0x0080u  /* PSP command tail length byte */
#define LOADFIX_PSP_TAIL_OFF         0x0081u  /* PSP command tail start */
#define LOADFIX_CMDSIZE_PARAS        0x0094u  /* CMDSIZE equ 94h */
#define LOADFIX_CONV_MEM_TOP_SEG     0xA000u  /* 640 KiB conventional memory top */
#define LOADFIX_REAL_MODE_LIMIT      0xFFFFFu /* 1 MiB 20-bit linear limit */

#define LOADFIX_EPB_SIZE             14u      /* DOS EXEC parameter block size */
#define LOADFIX_FCB_DEFAULT_SIZE     12u      /* drive byte + 11 space bytes */
#define LOADFIX_CMD_OPT_LEN          3u       /* strlen("/C ") */
#define LOADFIX_CMD_PARMS_CAP        128u     /* CmdParms db 128 dup (?) */
#define LOADFIX_MAX_CMD_TAIL_LEN     126u     /* 128 - len_byte - CR */
#define LOADFIX_EXEC_PATH_CAP        67u      /* ExecPath db 67 dup (?) */

#define LOADFIX_ASCII_TAB            0x09u
#define LOADFIX_ASCII_CR             0x0Du
#define LOADFIX_ASCII_SPACE          0x20u
#define LOADFIX_ASCII_SLASH          0x2Fu    /* '/' */
#define LOADFIX_ASCII_EQUAL          0x3Du    /* '=' */
#define LOADFIX_ASCII_QUESTION       0x3Fu    /* '?' */

#define LOADFIX_MCB_SIG_MIDDLE       0x4Du    /* 'M' */
#define LOADFIX_MCB_SIG_LAST         0x5Au    /* 'Z' */

/* ---- Status / error codes ---- */

#define LOADFIX_OK                   0u
#define LOADFIX_STATUS_HELP          1u       /* "/?" detected */
#define LOADFIX_ERR_NULL             2u
#define LOADFIX_ERR_NO_PARMS         3u       /* empty command line / CR */
#define LOADFIX_ERR_EPB_SHORT        4u
#define LOADFIX_ERR_EPB_BAD_FIELD    5u
#define LOADFIX_ERR_EPB_BAD_ADDR     6u
#define LOADFIX_ERR_OUT_TOO_SMALL    7u
#define LOADFIX_ERR_CMD_TOO_LONG     8u
#define LOADFIX_ERR_NO_ROOM_64K      9u       /* block ends <= 0x1000 */
#define LOADFIX_ERR_INSUFFICIENT_MEM 10u      /* not enough paras after pad */
#define LOADFIX_ERR_MCB_OOB          11u      /* block exceeds conv_top_seg */
#define LOADFIX_ERR_INVALID_ARG      12u
#define LOADFIX_NOT_FOUND            0xFFFFFFFFu

/* ---- Static scratch buffer & diagnostic state ---- */

#define LOADFIX_SCRATCH_CAP          4096u
static uint8_t g_scratch[LOADFIX_SCRATCH_CAP];

/* Decoded 14-byte DOS EXEC parameter block (ExecBlk in loadfix.asm) */
static uint32_t g_epb_env_seg;
static uint32_t g_epb_cmd_tail_off;
static uint32_t g_epb_cmd_tail_seg;
static uint32_t g_epb_fcb1_off;
static uint32_t g_epb_fcb1_seg;
static uint32_t g_epb_fcb2_off;
static uint32_t g_epb_fcb2_seg;

/* Last command-line split diagnostics */
static uint32_t g_cmd_help_flag;
static uint32_t g_cmd_exe_len;
static uint32_t g_cmd_tail_len;

/* Last MCB feasibility diagnostics */
static uint32_t g_mcb_pad_paras;
static uint32_t g_mcb_effective_seg;
static uint32_t g_mcb_avail_above_64k;
static uint32_t g_mcb_remaining_paras;
static uint32_t g_mcb_block_end_seg;

/* Last resize calculation diagnostics (start: in loadfix.asm) */
static uint32_t g_resize_base_paras;
static uint32_t g_resize_top_seg;
static uint32_t g_resize_threshold_seg;
static uint32_t g_resize_pad_paras;
static uint32_t g_resize_total_paras;

/* ---- Static byte / little-endian helpers (zero libc imports) ---- */

static uint32_t read_u16_le(const uint8_t *buf, uint32_t off) {
    return (uint32_t)buf[off] | ((uint32_t)buf[off + 1u] << 8);
}

static void write_u16_le(uint8_t *buf, uint32_t off, uint32_t val) {
    buf[off]      = (uint8_t)(val & 0xFFu);
    buf[off + 1u] = (uint8_t)((val >> 8) & 0xFFu);
}

static uint32_t is_dos_white(uint8_t ch) {
    return (ch == LOADFIX_ASCII_SPACE || ch == LOADFIX_ASCII_TAB) ? 1u : 0u;
}

static uint32_t is_cmd_term(uint8_t ch) {
    return (ch == LOADFIX_ASCII_CR || ch == 0u) ? 1u : 0u;
}

/* ---- Constant / buffer getters ---- */

WASM_EXPORT uint32_t loadfix_barrier_seg(void) {
    return LOADFIX_BARRIER_SEG;
}

WASM_EXPORT uint32_t loadfix_barrier_linear(void) {
    return LOADFIX_BARRIER_LINEAR;
}

WASM_EXPORT uint32_t loadfix_cmdsize_paras(void) {
    return LOADFIX_CMDSIZE_PARAS;
}

WASM_EXPORT uint32_t loadfix_paragraph_size(void) {
    return LOADFIX_PARAGRAPH_SIZE;
}

WASM_EXPORT uint32_t loadfix_epb_size(void) {
    return LOADFIX_EPB_SIZE;
}

WASM_EXPORT uint32_t loadfix_cmd_parms_cap(void) {
    return LOADFIX_CMD_PARMS_CAP;
}

WASM_EXPORT uint32_t loadfix_exec_path_cap(void) {
    return LOADFIX_EXEC_PATH_CAP;
}

WASM_EXPORT uint32_t loadfix_conv_mem_top_seg(void) {
    return LOADFIX_CONV_MEM_TOP_SEG;
}

WASM_EXPORT uint32_t loadfix_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t loadfix_get_scratch_cap(void) {
    return LOADFIX_SCRATCH_CAP;
}

/* ---- 64 KiB barrier check and paragraph alignment helpers ---- */

WASM_EXPORT uint32_t loadfix_align_bytes_to_paras(uint32_t bytes) {
    if (bytes > 0xFFFFFFF0u) {
        return 0x10000000u;
    }
    return (bytes + 15u) >> 4;
}

WASM_EXPORT uint32_t loadfix_paras_to_bytes(uint32_t paras) {
    return paras << 4;
}

WASM_EXPORT uint32_t loadfix_seg_to_linear(uint32_t seg) {
    return (seg & 0xFFFFu) << 4;
}

WASM_EXPORT uint32_t loadfix_real_mode_linear(uint32_t seg, uint32_t off) {
    return ((seg & 0xFFFFu) << 4) + (off & 0xFFFFu);
}

WASM_EXPORT uint32_t loadfix_is_seg_above_64k(uint32_t seg) {
    return (seg >= LOADFIX_BARRIER_SEG) ? 1u : 0u;
}

WASM_EXPORT uint32_t loadfix_is_linear_above_64k(uint32_t linear_addr) {
    return (linear_addr >= LOADFIX_BARRIER_LINEAR) ? 1u : 0u;
}

/* Paragraphs needed to push a load segment >= 0x1000 (linear 0x10000). */
WASM_EXPORT uint32_t loadfix_need_paras_for_seg(uint32_t load_seg) {
    if (load_seg >= LOADFIX_BARRIER_SEG) {
        return 0u;
    }
    return LOADFIX_BARRIER_SEG - load_seg;
}

/* Paragraphs needed to push a linear load address >= 0x10000. */
WASM_EXPORT uint32_t loadfix_need_paras_for_linear(uint32_t linear_addr) {
    if (linear_addr >= LOADFIX_BARRIER_LINEAR) {
        return 0u;
    }
    return (LOADFIX_BARRIER_LINEAR - linear_addr + 15u) >> 4;
}

/*
 * Exact start: paragraph resize math from loadfix.asm:
 *   base_paras = (end_prog_off + 15) >> 4
 *   top_seg    = psp_seg + base_paras
 *   threshold  = 1000h - cmd_size_paras  (cmd_size_paras defaults to CMDSIZE = 94h)
 *   if (top_seg < threshold) pad = threshold - top_seg else pad = 0
 *   total_paras = base_paras + pad
 */
WASM_EXPORT uint32_t loadfix_calc_resize_paras(uint32_t psp_seg,
                                               uint32_t end_prog_off,
                                               uint32_t cmd_size_paras) {
    uint32_t base_paras;
    uint32_t top_seg;
    uint32_t threshold_seg;
    uint32_t pad_paras;

    if (cmd_size_paras == 0u) {
        cmd_size_paras = LOADFIX_CMDSIZE_PARAS;
    }
    base_paras = loadfix_align_bytes_to_paras(end_prog_off);
    top_seg = psp_seg + base_paras;
    if (cmd_size_paras >= LOADFIX_BARRIER_SEG) {
        threshold_seg = 0u;
    } else {
        threshold_seg = LOADFIX_BARRIER_SEG - cmd_size_paras;
    }
    if (top_seg < threshold_seg) {
        pad_paras = threshold_seg - top_seg;
    } else {
        pad_paras = 0u;
    }

    g_resize_base_paras = base_paras;
    g_resize_top_seg = top_seg;
    g_resize_threshold_seg = threshold_seg;
    g_resize_pad_paras = pad_paras;
    g_resize_total_paras = base_paras + pad_paras;
    return g_resize_total_paras;
}

WASM_EXPORT uint32_t loadfix_get_resize_base_paras(void)    { return g_resize_base_paras; }
WASM_EXPORT uint32_t loadfix_get_resize_top_seg(void)       { return g_resize_top_seg; }
WASM_EXPORT uint32_t loadfix_get_resize_threshold_seg(void) { return g_resize_threshold_seg; }
WASM_EXPORT uint32_t loadfix_get_resize_pad_paras(void)     { return g_resize_pad_paras; }
WASM_EXPORT uint32_t loadfix_get_resize_total_paras(void)   { return g_resize_total_paras; }

/* ---- DOS EXEC parameter block (EPB 14B) encode / decode / validate ---- */

WASM_EXPORT uint32_t loadfix_epb_encode(uint32_t dst_ptr,
                                        uint32_t dst_len,
                                        uint32_t env_seg,
                                        uint32_t cmd_tail_off,
                                        uint32_t cmd_tail_seg,
                                        uint32_t fcb1_off,
                                        uint32_t fcb1_seg,
                                        uint32_t fcb2_off,
                                        uint32_t fcb2_seg) {
    uint8_t *dst;

    if (dst_ptr == 0u) {
        return LOADFIX_ERR_NULL;
    }
    if (dst_len < LOADFIX_EPB_SIZE) {
        return LOADFIX_ERR_EPB_SHORT;
    }
    if (env_seg > 0xFFFFu ||
        cmd_tail_off > 0xFFFFu || cmd_tail_seg > 0xFFFFu ||
        fcb1_off > 0xFFFFu || fcb1_seg > 0xFFFFu ||
        fcb2_off > 0xFFFFu || fcb2_seg > 0xFFFFu) {
        return LOADFIX_ERR_EPB_BAD_FIELD;
    }

    dst = (uint8_t *)(uintptr_t)dst_ptr;
    write_u16_le(dst, 0u,  env_seg);
    write_u16_le(dst, 2u,  cmd_tail_off);
    write_u16_le(dst, 4u,  cmd_tail_seg);
    write_u16_le(dst, 6u,  fcb1_off);
    write_u16_le(dst, 8u,  fcb1_seg);
    write_u16_le(dst, 10u, fcb2_off);
    write_u16_le(dst, 12u, fcb2_seg);
    return LOADFIX_OK;
}

WASM_EXPORT uint32_t loadfix_epb_decode(uint32_t src_ptr, uint32_t src_len) {
    const uint8_t *src;

    if (src_ptr == 0u) {
        return LOADFIX_ERR_NULL;
    }
    if (src_len < LOADFIX_EPB_SIZE) {
        return LOADFIX_ERR_EPB_SHORT;
    }

    src = (const uint8_t *)(uintptr_t)src_ptr;
    g_epb_env_seg      = read_u16_le(src, 0u);
    g_epb_cmd_tail_off = read_u16_le(src, 2u);
    g_epb_cmd_tail_seg = read_u16_le(src, 4u);
    g_epb_fcb1_off     = read_u16_le(src, 6u);
    g_epb_fcb1_seg     = read_u16_le(src, 8u);
    g_epb_fcb2_off     = read_u16_le(src, 10u);
    g_epb_fcb2_seg     = read_u16_le(src, 12u);
    return LOADFIX_OK;
}

WASM_EXPORT uint32_t loadfix_epb_validate(uint32_t src_ptr,
                                          uint32_t src_len,
                                          uint32_t require_ptrs) {
    uint32_t status;
    uint32_t cmd_lin;
    uint32_t fcb1_lin;
    uint32_t fcb2_lin;

    status = loadfix_epb_decode(src_ptr, src_len);
    if (status != LOADFIX_OK) {
        return status;
    }
    if (require_ptrs != 0u) {
        if (g_epb_cmd_tail_seg == 0u && g_epb_cmd_tail_off == 0u) {
            return LOADFIX_ERR_EPB_BAD_ADDR;
        }
        if (g_epb_fcb1_seg == 0u && g_epb_fcb1_off == 0u) {
            return LOADFIX_ERR_EPB_BAD_ADDR;
        }
        if (g_epb_fcb2_seg == 0u && g_epb_fcb2_off == 0u) {
            return LOADFIX_ERR_EPB_BAD_ADDR;
        }
    }
    cmd_lin  = (g_epb_cmd_tail_seg << 4) + g_epb_cmd_tail_off;
    fcb1_lin = (g_epb_fcb1_seg << 4) + g_epb_fcb1_off;
    fcb2_lin = (g_epb_fcb2_seg << 4) + g_epb_fcb2_off;

    if (cmd_lin > LOADFIX_REAL_MODE_LIMIT ||
        fcb1_lin > LOADFIX_REAL_MODE_LIMIT ||
        fcb2_lin > LOADFIX_REAL_MODE_LIMIT) {
        return LOADFIX_ERR_EPB_BAD_ADDR;
    }
    return LOADFIX_OK;
}

WASM_EXPORT uint32_t loadfix_epb_get_env_seg(void)      { return g_epb_env_seg; }
WASM_EXPORT uint32_t loadfix_epb_get_cmd_tail_off(void) { return g_epb_cmd_tail_off; }
WASM_EXPORT uint32_t loadfix_epb_get_cmd_tail_seg(void) { return g_epb_cmd_tail_seg; }
WASM_EXPORT uint32_t loadfix_epb_get_fcb1_off(void)     { return g_epb_fcb1_off; }
WASM_EXPORT uint32_t loadfix_epb_get_fcb1_seg(void)     { return g_epb_fcb1_seg; }
WASM_EXPORT uint32_t loadfix_epb_get_fcb2_off(void)     { return g_epb_fcb2_off; }
WASM_EXPORT uint32_t loadfix_epb_get_fcb2_seg(void)     { return g_epb_fcb2_seg; }

/* Writes MyFcb1/MyFcb2 default blank FCB (00h drive + 11 spaces). */
WASM_EXPORT uint32_t loadfix_init_default_fcb(uint32_t dst_ptr, uint32_t dst_len) {
    uint8_t *dst;
    uint32_t i;

    if (dst_ptr == 0u) {
        return LOADFIX_ERR_NULL;
    }
    if (dst_len < LOADFIX_FCB_DEFAULT_SIZE) {
        return LOADFIX_ERR_OUT_TOO_SMALL;
    }
    dst = (uint8_t *)(uintptr_t)dst_ptr;
    dst[0] = 0u;
    for (i = 1u; i < LOADFIX_FCB_DEFAULT_SIZE; i++) {
        dst[i] = LOADFIX_ASCII_SPACE;
    }
    return LOADFIX_OK;
}

/* ---- Command-line whitespace skip, help check, and splitter ---- */

WASM_EXPORT uint32_t loadfix_skip_white(uint32_t src_ptr, uint32_t src_len) {
    const uint8_t *src;
    uint32_t i;

    if (src_ptr == 0u) {
        return 0u;
    }
    src = (const uint8_t *)(uintptr_t)src_ptr;
    i = 0u;
    while (i < src_len && is_dos_white(src[i]) != 0u) {
        i++;
    }
    return i;
}

/* Checks for "/?" switch after leading whitespace (loadfix.asm Exec_prepare). */
WASM_EXPORT uint32_t loadfix_is_help_switch(uint32_t src_ptr, uint32_t src_len) {
    const uint8_t *src;
    uint32_t i;

    if (src_ptr == 0u) {
        return 0u;
    }
    src = (const uint8_t *)(uintptr_t)src_ptr;
    i = loadfix_skip_white(src_ptr, src_len);
    if (i + 1u < src_len &&
        src[i] == LOADFIX_ASCII_SLASH &&
        src[i + 1u] == LOADFIX_ASCII_QUESTION) {
        return 1u;
    }
    return 0u;
}

/*
 * Splits a DOS command line into:
 *   - exe_out: NUL-terminated executable path
 *   - tail_out: PSP command tail formatted as [len][bytes...][0x0D]
 *
 * Returns LOADFIX_OK, LOADFIX_STATUS_HELP ("/?"), or an error code.
 */
WASM_EXPORT uint32_t loadfix_split_cmdline(uint32_t src_ptr,
                                           uint32_t src_len,
                                           uint32_t exe_out_ptr,
                                           uint32_t exe_out_cap,
                                           uint32_t tail_out_ptr,
                                           uint32_t tail_out_cap) {
    const uint8_t *src;
    uint8_t *exe_out;
    uint8_t *tail_out;
    uint32_t pos;
    uint32_t exe_start;
    uint32_t exe_len;
    uint32_t tail_start;
    uint32_t tail_len;
    uint32_t i;

    g_cmd_help_flag = 0u;
    g_cmd_exe_len = 0u;
    g_cmd_tail_len = 0u;

    if (src_ptr == 0u || exe_out_ptr == 0u || tail_out_ptr == 0u) {
        return LOADFIX_ERR_NULL;
    }
    if (exe_out_cap < 2u || tail_out_cap < 2u) {
        return LOADFIX_ERR_OUT_TOO_SMALL;
    }

    src = (const uint8_t *)(uintptr_t)src_ptr;
    exe_out = (uint8_t *)(uintptr_t)exe_out_ptr;
    tail_out = (uint8_t *)(uintptr_t)tail_out_ptr;

    exe_out[0] = 0u;
    tail_out[0] = 0u;
    tail_out[1] = LOADFIX_ASCII_CR;

    pos = loadfix_skip_white(src_ptr, src_len);
    if (pos >= src_len || is_cmd_term(src[pos]) != 0u) {
        return LOADFIX_ERR_NO_PARMS;
    }

    if (pos + 1u < src_len &&
        src[pos] == LOADFIX_ASCII_SLASH &&
        src[pos + 1u] == LOADFIX_ASCII_QUESTION) {
        g_cmd_help_flag = 1u;
        return LOADFIX_STATUS_HELP;
    }

    exe_start = pos;
    while (pos < src_len &&
           is_dos_white(src[pos]) == 0u &&
           is_cmd_term(src[pos]) == 0u) {
        pos++;
    }
    exe_len = pos - exe_start;
    if (exe_len + 1u > exe_out_cap) {
        return LOADFIX_ERR_OUT_TOO_SMALL;
    }
    for (i = 0u; i < exe_len; i++) {
        exe_out[i] = src[exe_start + i];
    }
    exe_out[exe_len] = 0u;

    tail_start = pos;
    while (pos < src_len && is_cmd_term(src[pos]) == 0u) {
        pos++;
    }
    tail_len = pos - tail_start;
    if (tail_len > LOADFIX_MAX_CMD_TAIL_LEN) {
        return LOADFIX_ERR_CMD_TOO_LONG;
    }
    if (tail_len + 2u > tail_out_cap) {
        return LOADFIX_ERR_OUT_TOO_SMALL;
    }

    tail_out[0] = (uint8_t)tail_len;
    for (i = 0u; i < tail_len; i++) {
        tail_out[1u + i] = src[tail_start + i];
    }
    tail_out[1u + tail_len] = LOADFIX_ASCII_CR;

    g_cmd_exe_len = exe_len;
    g_cmd_tail_len = tail_len;
    return LOADFIX_OK;
}

/*
 * Builds the exact COMSPEC PSP tail used by loadfix.asm Exec_prepare:
 *   [len]["/C " + trimmed_cmdline][0x0D]
 */
WASM_EXPORT uint32_t loadfix_build_comspec_tail(uint32_t src_ptr,
                                                uint32_t src_len,
                                                uint32_t tail_out_ptr,
                                                uint32_t tail_out_cap) {
    const uint8_t *src;
    uint8_t *tail_out;
    uint32_t start;
    uint32_t pos;
    uint32_t arg_len;
    uint32_t total_len;
    uint32_t i;

    g_cmd_help_flag = 0u;
    g_cmd_tail_len = 0u;

    if (src_ptr == 0u || tail_out_ptr == 0u) {
        return LOADFIX_ERR_NULL;
    }
    if (tail_out_cap < 2u) {
        return LOADFIX_ERR_OUT_TOO_SMALL;
    }

    src = (const uint8_t *)(uintptr_t)src_ptr;
    tail_out = (uint8_t *)(uintptr_t)tail_out_ptr;

    start = loadfix_skip_white(src_ptr, src_len);
    if (start >= src_len || is_cmd_term(src[start]) != 0u) {
        return LOADFIX_ERR_NO_PARMS;
    }
    if (start + 1u < src_len &&
        src[start] == LOADFIX_ASCII_SLASH &&
        src[start + 1u] == LOADFIX_ASCII_QUESTION) {
        g_cmd_help_flag = 1u;
        return LOADFIX_STATUS_HELP;
    }

    pos = start;
    while (pos < src_len && is_cmd_term(src[pos]) == 0u) {
        pos++;
    }
    arg_len = pos - start;
    total_len = LOADFIX_CMD_OPT_LEN + arg_len;
    if (total_len > LOADFIX_MAX_CMD_TAIL_LEN) {
        return LOADFIX_ERR_CMD_TOO_LONG;
    }
    if (total_len + 2u > tail_out_cap) {
        return LOADFIX_ERR_OUT_TOO_SMALL;
    }

    tail_out[0] = (uint8_t)total_len;
    tail_out[1] = (uint8_t)'/';
    tail_out[2] = (uint8_t)'C';
    tail_out[3] = LOADFIX_ASCII_SPACE;
    for (i = 0u; i < arg_len; i++) {
        tail_out[4u + i] = src[start + i];
    }
    tail_out[1u + total_len] = LOADFIX_ASCII_CR;

    g_cmd_tail_len = total_len;
    return LOADFIX_OK;
}

WASM_EXPORT uint32_t loadfix_cmd_get_help_flag(void) { return g_cmd_help_flag; }
WASM_EXPORT uint32_t loadfix_cmd_get_exe_len(void)   { return g_cmd_exe_len; }
WASM_EXPORT uint32_t loadfix_cmd_get_tail_len(void)  { return g_cmd_tail_len; }

/* ---- Environment variable lookup (find / find_comspec in loadfix.asm) ---- */

WASM_EXPORT uint32_t loadfix_find_env_var(uint32_t env_ptr,
                                          uint32_t env_len,
                                          uint32_t name_ptr,
                                          uint32_t name_len) {
    const uint8_t *env;
    const uint8_t *name;
    uint32_t pos;
    uint32_t i;
    uint32_t match;

    if (env_ptr == 0u || env_len == 0u || name_ptr == 0u || name_len == 0u) {
        return LOADFIX_NOT_FOUND;
    }

    env = (const uint8_t *)(uintptr_t)env_ptr;
    name = (const uint8_t *)(uintptr_t)name_ptr;
    pos = 0u;

    while (pos < env_len && env[pos] != 0u) {
        if (pos + name_len < env_len) {
            match = 1u;
            for (i = 0u; i < name_len; i++) {
                if (env[pos + i] != name[i]) {
                    match = 0u;
                    break;
                }
            }
            if (match != 0u && env[pos + name_len] == LOADFIX_ASCII_EQUAL) {
                return pos + name_len + 1u;
            }
        }
        while (pos < env_len && env[pos] != 0u) {
            pos++;
        }
        if (pos < env_len) {
            pos++;
        }
    }
    return LOADFIX_NOT_FOUND;
}

/* ---- MCB padding and conventional-memory feasibility checker ---- */

/*
 * Checks whether a DOS MCB data block [mcb_data_seg, mcb_data_seg + mcb_size_paras)
 * can hold target_image_paras strictly at or above the 64 KiB barrier (0x1000).
 * Passing conv_top_seg == 0 uses the standard 640 KiB top (0xA000).
 */
WASM_EXPORT uint32_t loadfix_check_mcb_feasible(uint32_t mcb_data_seg,
                                                uint32_t mcb_size_paras,
                                                uint32_t target_image_paras,
                                                uint32_t conv_top_seg) {
    uint32_t block_end_seg;
    uint32_t pad_paras;
    uint32_t effective_seg;
    uint32_t avail_above_64k;

    g_mcb_pad_paras = 0u;
    g_mcb_effective_seg = 0u;
    g_mcb_avail_above_64k = 0u;
    g_mcb_remaining_paras = 0u;
    g_mcb_block_end_seg = 0u;

    if (conv_top_seg == 0u) {
        conv_top_seg = LOADFIX_CONV_MEM_TOP_SEG;
    }
    if (mcb_size_paras == 0u) {
        return LOADFIX_ERR_INVALID_ARG;
    }
    if (mcb_data_seg > conv_top_seg) {
        return LOADFIX_ERR_MCB_OOB;
    }
    if (mcb_size_paras > conv_top_seg - mcb_data_seg) {
        return LOADFIX_ERR_MCB_OOB;
    }

    block_end_seg = mcb_data_seg + mcb_size_paras;
    pad_paras = loadfix_need_paras_for_seg(mcb_data_seg);
    effective_seg = mcb_data_seg + pad_paras;

    g_mcb_pad_paras = pad_paras;
    g_mcb_effective_seg = effective_seg;
    g_mcb_block_end_seg = block_end_seg;

    if (effective_seg >= block_end_seg) {
        return LOADFIX_ERR_NO_ROOM_64K;
    }

    avail_above_64k = block_end_seg - effective_seg;
    g_mcb_avail_above_64k = avail_above_64k;

    if (target_image_paras > avail_above_64k) {
        return LOADFIX_ERR_INSUFFICIENT_MEM;
    }

    g_mcb_remaining_paras = avail_above_64k - target_image_paras;
    return LOADFIX_OK;
}

WASM_EXPORT uint32_t loadfix_mcb_is_valid_sig(uint8_t sig) {
    return (sig == LOADFIX_MCB_SIG_MIDDLE || sig == LOADFIX_MCB_SIG_LAST) ? 1u : 0u;
}

WASM_EXPORT uint32_t loadfix_mcb_get_pad_paras(void)       { return g_mcb_pad_paras; }
WASM_EXPORT uint32_t loadfix_mcb_get_effective_seg(void)   { return g_mcb_effective_seg; }
WASM_EXPORT uint32_t loadfix_mcb_get_avail_above_64k(void) { return g_mcb_avail_above_64k; }
WASM_EXPORT uint32_t loadfix_mcb_get_remaining_paras(void) { return g_mcb_remaining_paras; }
WASM_EXPORT uint32_t loadfix_mcb_get_block_end_seg(void)   { return g_mcb_block_end_seg; }
