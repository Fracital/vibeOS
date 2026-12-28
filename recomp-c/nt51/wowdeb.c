/*
 * NT 5.1 (Windows XP SP1) WOW16 WOWDEB core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/wowdeb/wowdeb.c:
 *       MAX_COMMUNICATION_BLOCK_SIZE (4096), DEAD_VALUE (0xFEFEFEFE),
 *       WowKillRemoteTask remote call COM_HEADER handshake and
 *       wArgsPassed even byte count validation (0..32 bytes).
 *   - base/mvdm/wow16/wowdeb/wowdeb.rc and wowdeb.rcv:
 *       VER_INTERNALNAME_STR ("WOWDEB"),
 *       VER_ORIGINALFILENAME_STR ("WOWDEB.EXE"),
 *       VER_FILEDESCRIPTION_STR ("Windows Win16 Debugging Helper").
 *   - base/mvdm/inc/dbginfo.h:
 *       COM_HEADER (16 bytes: dwBlockAddress, dwReturnValue, wArgsPassed,
 *       wArgsSize, wBlockLength, wSuccess),
 *       VDM_BREAKPOINT (Flags, Opcode, Count, Seg, Offset),
 *       MAX_VDM_BREAKPOINTS (16), VDM_TEMPBP (0),
 *       VDMBP_SET (0x01), VDMBP_ENABLED (0x02), VDMBP_FLUSH (0x04),
 *       VDMBP_PENDING (0x08), VDMBP_V86 (0x10).
 *
 * Notes:
 *   - NT 5.1 dbginfo.h defines MAX_VDM_BREAKPOINTS = 16; this module
 *     provides a 32-slot software INT3 (0xCC) table while exposing the
 *     real NT 5.1 constant via wowdeb_get_nt51_vdm_bp_max().
 *   - Freestanding rules: zero imports, no memcpy/memset/__multi3,
 *     static byte loops, static scratch buffer (64 KiB wasm32 stack),
 *     uint8_t/uint32_t exported params only, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Constants from base/mvdm/wow16/wowdeb/wowdeb.c ---- */
#define WOWDEB_MAX_COMM_BLOCK_SIZE 4096u
#define WOWDEB_DEAD_VALUE          0xFEFEFEFEu
#define WOWDEB_MAX_ARGS_BYTES      32u
#define WOWDEB_COM_HEADER_SIZE     16u

/* ---- Constants from base/mvdm/inc/dbginfo.h ---- */
#define WOWDEB_NT51_VDM_BP_MAX     16u
#define WOWDEB_NT51_VDM_TEMPBP     0u

#define VDMBP_SET                  0x01u
#define VDMBP_ENABLED              0x02u
#define VDMBP_FLUSH                0x04u
#define VDMBP_PENDING              0x08u
#define VDMBP_V86                  0x10u
#define VDMBP_EXTRA_MASK           (VDMBP_FLUSH | VDMBP_PENDING | VDMBP_V86)

/* ---- Breakpoint table limits ---- */
#define WOWDEB_MAX_BP              32u
#define WOWDEB_INT3_OPCODE         0xCCu
#define WOWDEB_INVALID_INDEX       0xFFFFFFFFu

/* ---- Debug command IDs ---- */
#define WOWDEB_CMD_UNKNOWN         0u
#define WOWDEB_CMD_STOP            1u
#define WOWDEB_CMD_GO              2u
#define WOWDEB_CMD_STEP            3u
#define WOWDEB_CMD_BP              4u
#define WOWDEB_CMD_DUMP            5u
#define WOWDEB_CMD_UNASSEMBLE      6u
#define WOWDEB_CMD_REGS            7u
#define WOWDEB_CMD_QUIT            8u

/* ---- Debug state machine states ---- */
#define WOWDEB_STATE_IDLE          0u
#define WOWDEB_STATE_RUNNING       1u
#define WOWDEB_STATE_STOPPED       2u
#define WOWDEB_STATE_STEPPING      3u
#define WOWDEB_STATE_FAULTED       4u
#define WOWDEB_STATE_TERMINATED    5u

/* ---- Debug state machine events ---- */
#define WOWDEB_EVT_NONE            0u
#define WOWDEB_EVT_ATTACH          1u
#define WOWDEB_EVT_GO              2u
#define WOWDEB_EVT_STEP            3u
#define WOWDEB_EVT_STOP            4u
#define WOWDEB_EVT_BP_HIT          5u
#define WOWDEB_EVT_EXCEPTION       6u
#define WOWDEB_EVT_DETACH          7u
#define WOWDEB_EVT_REMOTE_CALL     8u

typedef struct {
    uint8_t flags;
    uint8_t orig_byte;
    uint16_t reserved;
    uint32_t hit_count;
    uint32_t seg;
    uint32_t offset;
} wowdeb_bp_slot_t;

/* Static storage to keep wasm32 stack usage tiny and avoid malloc. */
static uint8_t g_scratch[WOWDEB_MAX_COMM_BLOCK_SIZE];
static wowdeb_bp_slot_t g_bp_table[WOWDEB_MAX_BP];

static uint32_t g_state = WOWDEB_STATE_IDLE;
static uint32_t g_last_event = WOWDEB_EVT_NONE;
static uint32_t g_stop_count = 0u;
static uint32_t g_step_count = 0u;
static uint32_t g_remote_call_count = 0u;

static const char g_hex_upper[16] = {
    '0', '1', '2', '3', '4', '5', '6', '7',
    '8', '9', 'A', 'B', 'C', 'D', 'E', 'F'
};

/* ---- Internal freestanding helpers (no libc imports) ---- */

static void wd_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void wd_write_u16_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
}

static void wd_write_u32_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8) & 0xFFu);
    dst[2] = (uint8_t)((val >> 16) & 0xFFu);
    dst[3] = (uint8_t)((val >> 24) & 0xFFu);
}

static uint32_t wd_read_u16_le(const uint8_t *src) {
    return (uint32_t)src[0] | ((uint32_t)src[1] << 8);
}

static uint32_t wd_is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint8_t wd_to_lower(uint8_t c) {
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static int32_t wd_hex_digit(uint8_t c) {
    if (c >= '0' && c <= '9') {
        return (int32_t)(c - '0');
    }
    if (c >= 'a' && c <= 'f') {
        return (int32_t)(c - 'a' + 10);
    }
    if (c >= 'A' && c <= 'F') {
        return (int32_t)(c - 'A' + 10);
    }
    return -1;
}

static uint32_t wd_tok_eq(const uint8_t *tok, uint32_t len, const char *lit) {
    uint32_t i = 0u;
    while (i < len && lit[i] != '\0') {
        if (wd_to_lower(tok[i]) != (uint8_t)lit[i]) {
            return 0u;
        }
        i++;
    }
    return (i == len && lit[i] == '\0') ? 1u : 0u;
}

static void wd_clear_slot(wowdeb_bp_slot_t *s) {
    s->flags = 0u;
    s->orig_byte = 0u;
    s->reserved = 0u;
    s->hit_count = 0u;
    s->seg = 0u;
    s->offset = 0u;
}

/* ---- Core info and scratch buffer exports ---- */

WASM_EXPORT uint32_t wowdeb_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)&g_scratch[0];
}

WASM_EXPORT uint32_t wowdeb_get_scratch_size(void) {
    return WOWDEB_MAX_COMM_BLOCK_SIZE;
}

WASM_EXPORT uint32_t wowdeb_get_bp_capacity(void) {
    return WOWDEB_MAX_BP;
}

WASM_EXPORT uint32_t wowdeb_get_nt51_vdm_bp_max(void) {
    return WOWDEB_NT51_VDM_BP_MAX;
}

WASM_EXPORT uint32_t wowdeb_get_dead_value(void) {
    return WOWDEB_DEAD_VALUE;
}

WASM_EXPORT void wowdeb_bp_clear_all(void) {
    uint32_t i;
    for (i = 0u; i < WOWDEB_MAX_BP; i++) {
        wd_clear_slot(&g_bp_table[i]);
    }
}

WASM_EXPORT void wowdeb_reset(void) {
    wd_zero(g_scratch, WOWDEB_MAX_COMM_BLOCK_SIZE);
    wowdeb_bp_clear_all();
    g_state = WOWDEB_STATE_IDLE;
    g_last_event = WOWDEB_EVT_NONE;
    g_stop_count = 0u;
    g_step_count = 0u;
    g_remote_call_count = 0u;
}

/* ---- COM_HEADER helpers (wowdeb.c / dbginfo.h) ---- */

WASM_EXPORT uint32_t wowdeb_com_header_validate_args(
    uint32_t w_args_passed,
    uint32_t w_args_size,
    uint32_t block_len
) {
    if (block_len <= WOWDEB_COM_HEADER_SIZE) {
        return 0u;
    }
    /* wowdeb.c switch(wArgsPassed) accepts even byte counts 0..32. */
    if ((w_args_passed & 1u) != 0u || w_args_passed > WOWDEB_MAX_ARGS_BYTES) {
        return 0u;
    }
    if (w_args_size < w_args_passed) {
        return 0u;
    }
    if (w_args_size >= block_len - WOWDEB_COM_HEADER_SIZE) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t wowdeb_com_header_pack(
    uint32_t out_ptr,
    uint32_t block_addr,
    uint32_t return_value,
    uint32_t args_passed,
    uint32_t args_size,
    uint32_t block_len,
    uint32_t success
) {
    uint8_t *out;
    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;
    wd_write_u32_le(out + 0, block_addr);
    wd_write_u32_le(out + 4, return_value);
    wd_write_u16_le(out + 8, args_passed);
    wd_write_u16_le(out + 10, args_size);
    wd_write_u16_le(out + 12, block_len);
    wd_write_u16_le(out + 14, success ? 1u : 0u);
    return WOWDEB_COM_HEADER_SIZE;
}

WASM_EXPORT uint32_t wowdeb_com_header_unpack_args(uint32_t hdr_ptr) {
    const uint8_t *hdr;
    uint32_t args_passed;
    uint32_t args_size;
    uint32_t block_len;
    if (hdr_ptr == 0u) {
        return WOWDEB_INVALID_INDEX;
    }
    hdr = (const uint8_t *)(uintptr_t)hdr_ptr;
    args_passed = wd_read_u16_le(hdr + 8);
    args_size = wd_read_u16_le(hdr + 10);
    block_len = wd_read_u16_le(hdr + 12);
    if (!wowdeb_com_header_validate_args(args_passed, args_size, block_len)) {
        return WOWDEB_INVALID_INDEX;
    }
    return args_passed;
}

/* ---- Software INT3 breakpoint slot table ---- */

WASM_EXPORT uint32_t wowdeb_bp_lookup(uint32_t seg, uint32_t offset) {
    uint32_t i;
    for (i = 0u; i < WOWDEB_MAX_BP; i++) {
        if ((g_bp_table[i].flags & VDMBP_SET) != 0u &&
            g_bp_table[i].seg == seg &&
            g_bp_table[i].offset == offset) {
            return i;
        }
    }
    return WOWDEB_INVALID_INDEX;
}

WASM_EXPORT uint32_t wowdeb_bp_set(
    uint32_t seg,
    uint32_t offset,
    uint8_t orig_byte,
    uint32_t extra_flags
) {
    uint32_t slot;
    uint32_t i;

    slot = wowdeb_bp_lookup(seg, offset);
    if (slot == WOWDEB_INVALID_INDEX) {
        for (i = 0u; i < WOWDEB_MAX_BP; i++) {
            if ((g_bp_table[i].flags & VDMBP_SET) == 0u) {
                slot = i;
                break;
            }
        }
    }
    if (slot == WOWDEB_INVALID_INDEX) {
        return WOWDEB_INVALID_INDEX;
    }

    g_bp_table[slot].flags = (uint8_t)(VDMBP_SET | VDMBP_ENABLED | (extra_flags & VDMBP_EXTRA_MASK));
    g_bp_table[slot].orig_byte = orig_byte;
    g_bp_table[slot].reserved = 0u;
    g_bp_table[slot].hit_count = 0u;
    g_bp_table[slot].seg = seg;
    g_bp_table[slot].offset = offset;
    return slot;
}

WASM_EXPORT uint32_t wowdeb_bp_clear(uint32_t slot) {
    uint32_t was_set;
    if (slot >= WOWDEB_MAX_BP) {
        return 0u;
    }
    was_set = (g_bp_table[slot].flags & VDMBP_SET) ? 1u : 0u;
    wd_clear_slot(&g_bp_table[slot]);
    return was_set;
}

WASM_EXPORT uint32_t wowdeb_bp_enable(uint32_t slot, uint32_t enabled) {
    if (slot >= WOWDEB_MAX_BP) {
        return 0u;
    }
    if ((g_bp_table[slot].flags & VDMBP_SET) == 0u) {
        return 0u;
    }
    if (enabled) {
        g_bp_table[slot].flags = (uint8_t)(g_bp_table[slot].flags | VDMBP_ENABLED);
    } else {
        g_bp_table[slot].flags = (uint8_t)(g_bp_table[slot].flags & (uint8_t)(~VDMBP_ENABLED));
    }
    return 1u;
}

WASM_EXPORT uint32_t wowdeb_bp_hit(uint32_t slot) {
    if (slot >= WOWDEB_MAX_BP) {
        return 0u;
    }
    if ((g_bp_table[slot].flags & (VDMBP_SET | VDMBP_ENABLED)) != (VDMBP_SET | VDMBP_ENABLED)) {
        return 0u;
    }
    g_bp_table[slot].hit_count++;
    return g_bp_table[slot].hit_count;
}

WASM_EXPORT uint32_t wowdeb_bp_get_flags(uint32_t slot) {
    if (slot >= WOWDEB_MAX_BP) {
        return 0u;
    }
    return (uint32_t)g_bp_table[slot].flags;
}

WASM_EXPORT uint32_t wowdeb_bp_get_orig_byte(uint32_t slot) {
    if (slot >= WOWDEB_MAX_BP) {
        return 0u;
    }
    return (uint32_t)g_bp_table[slot].orig_byte;
}

WASM_EXPORT uint32_t wowdeb_bp_get_hit_count(uint32_t slot) {
    if (slot >= WOWDEB_MAX_BP) {
        return 0u;
    }
    return g_bp_table[slot].hit_count;
}

WASM_EXPORT uint32_t wowdeb_bp_get_seg(uint32_t slot) {
    if (slot >= WOWDEB_MAX_BP) {
        return 0u;
    }
    return g_bp_table[slot].seg;
}

WASM_EXPORT uint32_t wowdeb_bp_get_offset(uint32_t slot) {
    if (slot >= WOWDEB_MAX_BP) {
        return 0u;
    }
    return g_bp_table[slot].offset;
}

WASM_EXPORT uint32_t wowdeb_bp_count_active(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < WOWDEB_MAX_BP; i++) {
        if ((g_bp_table[i].flags & (VDMBP_SET | VDMBP_ENABLED)) == (VDMBP_SET | VDMBP_ENABLED)) {
            count++;
        }
    }
    return count;
}

/* ---- 16-bit / 32-bit hex address parser and formatter ---- */

static uint32_t wd_parse_hex_part(
    const uint8_t *s,
    uint32_t len,
    uint32_t *pos,
    uint32_t max_digits,
    uint32_t *out_val
) {
    uint32_t p = *pos;
    uint32_t val = 0u;
    uint32_t digits = 0u;

    if (p + 1u < len && s[p] == '0' && (s[p + 1u] == 'x' || s[p + 1u] == 'X')) {
        p += 2u;
    }
    while (p < len) {
        int32_t d = wd_hex_digit(s[p]);
        if (d < 0) {
            break;
        }
        digits++;
        if (digits > max_digits) {
            return 0u;
        }
        val = (val << 4) | (uint32_t)d;
        p++;
    }
    if (digits == 0u) {
        return 0u;
    }
    *pos = p;
    *out_val = val;
    return 1u;
}

WASM_EXPORT uint32_t wowdeb_parse_hex_addr(
    uint32_t str_ptr,
    uint32_t str_len,
    uint32_t out_seg_ptr,
    uint32_t out_off_ptr,
    uint32_t out_is_seg_ptr
) {
    const uint8_t *s;
    uint32_t p = 0u;
    uint32_t first = 0u;
    uint32_t second = 0u;
    uint32_t is_seg = 0u;

    if (str_ptr == 0u || out_seg_ptr == 0u || out_off_ptr == 0u || out_is_seg_ptr == 0u) {
        return 0u;
    }
    s = (const uint8_t *)(uintptr_t)str_ptr;

    while (p < str_len && wd_is_space(s[p])) {
        p++;
    }
    if (!wd_parse_hex_part(s, str_len, &p, 8u, &first)) {
        return 0u;
    }

    if (p < str_len && s[p] == ':') {
        if (first > 0xFFFFu) {
            return 0u;
        }
        p++;
        if (!wd_parse_hex_part(s, str_len, &p, 8u, &second)) {
            return 0u;
        }
        is_seg = 1u;
    }

    while (p < str_len && wd_is_space(s[p])) {
        p++;
    }
    if (p != str_len) {
        return 0u;
    }

    if (is_seg) {
        *(uint32_t *)(uintptr_t)out_seg_ptr = first;
        *(uint32_t *)(uintptr_t)out_off_ptr = second;
        *(uint32_t *)(uintptr_t)out_is_seg_ptr = 1u;
    } else {
        *(uint32_t *)(uintptr_t)out_seg_ptr = 0u;
        *(uint32_t *)(uintptr_t)out_off_ptr = first;
        *(uint32_t *)(uintptr_t)out_is_seg_ptr = 0u;
    }
    return 1u;
}

static void wd_put_hex_fixed(uint8_t *dst, uint32_t val, uint32_t digits) {
    uint32_t i;
    for (i = 0u; i < digits; i++) {
        uint32_t shift = (digits - 1u - i) * 4u;
        dst[i] = (uint8_t)g_hex_upper[(val >> shift) & 0xFu];
    }
}

WASM_EXPORT uint32_t wowdeb_format_hex_addr(
    uint32_t seg,
    uint32_t offset,
    uint32_t is_segmented,
    uint32_t out_ptr,
    uint32_t out_cap
) {
    uint8_t *out;
    uint32_t off_digits;
    uint32_t needed;

    if (out_ptr == 0u) {
        return 0u;
    }
    out = (uint8_t *)(uintptr_t)out_ptr;

    if (is_segmented) {
        off_digits = (offset > 0xFFFFu) ? 8u : 4u;
        needed = 4u + 1u + off_digits;
        if (out_cap < needed + 1u) {
            return 0u;
        }
        wd_put_hex_fixed(out, seg & 0xFFFFu, 4u);
        out[4] = ':';
        wd_put_hex_fixed(out + 5, offset, off_digits);
        out[needed] = '\0';
        return needed;
    }

    needed = 8u;
    if (out_cap < needed + 1u) {
        return 0u;
    }
    wd_put_hex_fixed(out, offset, 8u);
    out[needed] = '\0';
    return needed;
}

/* ---- Debug command classifier and state machine ---- */

WASM_EXPORT uint32_t wowdeb_classify_cmd(uint32_t str_ptr, uint32_t str_len) {
    const uint8_t *s;
    uint32_t start = 0u;
    uint32_t end = 0u;
    const uint8_t *tok;
    uint32_t len;

    if (str_ptr == 0u || str_len == 0u) {
        return WOWDEB_CMD_UNKNOWN;
    }
    s = (const uint8_t *)(uintptr_t)str_ptr;

    while (start < str_len && wd_is_space(s[start])) {
        start++;
    }
    if (start >= str_len) {
        return WOWDEB_CMD_UNKNOWN;
    }
    end = start;
    while (end < str_len && !wd_is_space(s[end])) {
        end++;
    }
    tok = s + start;
    len = end - start;

    if (wd_tok_eq(tok, len, "stop") || wd_tok_eq(tok, len, "break") ||
        wd_tok_eq(tok, len, "halt") || wd_tok_eq(tok, len, "b!")) {
        return WOWDEB_CMD_STOP;
    }
    if (wd_tok_eq(tok, len, "g") || wd_tok_eq(tok, len, "go") ||
        wd_tok_eq(tok, len, "cont") || wd_tok_eq(tok, len, "continue") ||
        wd_tok_eq(tok, len, "run")) {
        return WOWDEB_CMD_GO;
    }
    if (wd_tok_eq(tok, len, "t") || wd_tok_eq(tok, len, "p") ||
        wd_tok_eq(tok, len, "step") || wd_tok_eq(tok, len, "trace") ||
        wd_tok_eq(tok, len, "si") || wd_tok_eq(tok, len, "ni")) {
        return WOWDEB_CMD_STEP;
    }
    if (wd_tok_eq(tok, len, "bp") || wd_tok_eq(tok, len, "bc") ||
        wd_tok_eq(tok, len, "be") || wd_tok_eq(tok, len, "bd") ||
        wd_tok_eq(tok, len, "bl") || wd_tok_eq(tok, len, "breakpt")) {
        return WOWDEB_CMD_BP;
    }
    if (wd_tok_eq(tok, len, "d") || wd_tok_eq(tok, len, "db") ||
        wd_tok_eq(tok, len, "dw") || wd_tok_eq(tok, len, "dd") ||
        wd_tok_eq(tok, len, "dump")) {
        return WOWDEB_CMD_DUMP;
    }
    if (wd_tok_eq(tok, len, "u") || wd_tok_eq(tok, len, "unassemble") ||
        wd_tok_eq(tok, len, "disasm")) {
        return WOWDEB_CMD_UNASSEMBLE;
    }
    if (wd_tok_eq(tok, len, "r") || wd_tok_eq(tok, len, "regs") ||
        wd_tok_eq(tok, len, "registers")) {
        return WOWDEB_CMD_REGS;
    }
    if (wd_tok_eq(tok, len, "q") || wd_tok_eq(tok, len, "quit") ||
        wd_tok_eq(tok, len, "exit")) {
        return WOWDEB_CMD_QUIT;
    }
    return WOWDEB_CMD_UNKNOWN;
}

WASM_EXPORT uint32_t wowdeb_state_get(void) {
    return g_state;
}

WASM_EXPORT uint32_t wowdeb_state_get_last_event(void) {
    return g_last_event;
}

WASM_EXPORT uint32_t wowdeb_state_get_stop_count(void) {
    return g_stop_count;
}

WASM_EXPORT uint32_t wowdeb_state_get_step_count(void) {
    return g_step_count;
}

WASM_EXPORT uint32_t wowdeb_state_get_remote_call_count(void) {
    return g_remote_call_count;
}

WASM_EXPORT uint32_t wowdeb_state_step(uint32_t event) {
    uint32_t next = WOWDEB_INVALID_INDEX;

    switch (event) {
        case WOWDEB_EVT_ATTACH:
            if (g_state == WOWDEB_STATE_IDLE) {
                next = WOWDEB_STATE_STOPPED;
            }
            break;
        case WOWDEB_EVT_GO:
            if (g_state == WOWDEB_STATE_STOPPED || g_state == WOWDEB_STATE_STEPPING) {
                next = WOWDEB_STATE_RUNNING;
            }
            break;
        case WOWDEB_EVT_STEP:
            if (g_state == WOWDEB_STATE_STOPPED || g_state == WOWDEB_STATE_STEPPING) {
                next = WOWDEB_STATE_STEPPING;
                g_step_count++;
            }
            break;
        case WOWDEB_EVT_STOP:
        case WOWDEB_EVT_BP_HIT:
            if (g_state == WOWDEB_STATE_RUNNING || g_state == WOWDEB_STATE_STEPPING) {
                next = WOWDEB_STATE_STOPPED;
                g_stop_count++;
            }
            break;
        case WOWDEB_EVT_EXCEPTION:
            if (g_state == WOWDEB_STATE_RUNNING || g_state == WOWDEB_STATE_STEPPING) {
                next = WOWDEB_STATE_FAULTED;
                g_stop_count++;
            }
            break;
        case WOWDEB_EVT_REMOTE_CALL:
            /* Models WowKillRemoteTask servicing a 16-bit helper call while stopped. */
            if (g_state == WOWDEB_STATE_STOPPED || g_state == WOWDEB_STATE_RUNNING) {
                next = g_state;
                g_remote_call_count++;
            }
            break;
        case WOWDEB_EVT_DETACH:
            if (g_state != WOWDEB_STATE_IDLE) {
                next = WOWDEB_STATE_TERMINATED;
            }
            break;
        default:
            break;
    }

    if (next == WOWDEB_INVALID_INDEX) {
        return WOWDEB_INVALID_INDEX;
    }
    g_state = next;
    g_last_event = event;
    return g_state;
}

/* ---- Memory dump hex + ASCII line formatter ---- */

/*
 * Formats up to 16 bytes as:
 *   "00401000: 4D 5A 90 00 03 00 00 00-04 00 00 00 FF FF 00 00  MZ.............."
 * Total width for a full line is 8 + 2 + 47 + 2 + 16 = 75 chars (+ NUL = 76).
 */
WASM_EXPORT uint32_t wowdeb_format_dump_line(
    uint32_t offset,
    uint32_t data_ptr,
    uint32_t data_len,
    uint32_t out_ptr,
    uint32_t out_cap
) {
    const uint8_t *data;
    uint8_t *out;
    uint32_t n;
    uint32_t pos = 0u;
    uint32_t i;

    if (out_ptr == 0u) {
        return 0u;
    }
    if (data_len > 0u && data_ptr == 0u) {
        return 0u;
    }
    n = (data_len > 16u) ? 16u : data_len;
    if (out_cap < 76u) {
        return 0u;
    }

    data = (const uint8_t *)(uintptr_t)data_ptr;
    out = (uint8_t *)(uintptr_t)out_ptr;

    wd_put_hex_fixed(out + pos, offset, 8u);
    pos += 8u;
    out[pos++] = ':';
    out[pos++] = ' ';

    for (i = 0u; i < 16u; i++) {
        if (i < n) {
            uint8_t b = data[i];
            out[pos++] = (uint8_t)g_hex_upper[(b >> 4) & 0xFu];
            out[pos++] = (uint8_t)g_hex_upper[b & 0xFu];
        } else {
            out[pos++] = ' ';
            out[pos++] = ' ';
        }
        if (i == 7u) {
            out[pos++] = (i + 1u < n) ? '-' : ' ';
        } else if (i < 15u) {
            out[pos++] = ' ';
        }
    }

    out[pos++] = ' ';
    out[pos++] = ' ';

    for (i = 0u; i < n; i++) {
        uint8_t b = data[i];
        if (b >= 0x20u && b <= 0x7Eu) {
            out[pos++] = b;
        } else {
            out[pos++] = '.';
        }
    }

    out[pos] = '\0';
    return pos;
}
