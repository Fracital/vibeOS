/*
 * NT 5.1 (Windows XP SP1) DOS KEYB core helpers
 * ported from real NT 5.1 source to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/dos/v86/cmd/keyb/keybsys.inc:
 *       KEYBSYS_HEADER (KH_SIGNATURE = 0FFh,'KEYB   ', KH_MAX_COM_SZ,
 *       KH_MAX_SPEC_SZ, KH_MAX_LOGIC_SZ, KH_NUM_ID, KH_NUM_LANG,
 *       KH_LANG_PTRS), KEYBSYS_ID_PTRS, KEYBSYS_LANG_PTRS,
 *       KEYBSYS_LANG_ENTRY, KEYBSYS_CP_PTRS, KEYBSYS_STATE_LOGIC,
 *       KEYBSYS_XLAT_SECT, KEYBSYS_STATE
 *   - base/mvdm/dos/v86/cmd/keyb/keybequ.inc:
 *       INT_2F_SUB_FUNC (0ADh), DLY_15ms (995), MOUSE_OBF (20h),
 *       SCAN_CODE_CMD (0F0h), FILE_BUFFER_SIZE (480)
 *   - base/mvdm/dos/v86/cmd/keyb/keybshar.inc:
 *       TYPEWRITER_CAPS_LK (8000h), SHIFTS_TO_LOGIC (2000h),
 *       SWITCHABLE (1000h), EXT_16 (8000h), EXT_122 (4000h),
 *       EITHER_SHIFT (80h), EITHER_CTL (40h), EITHER_ALT (20h),
 *       ASCII_ONLY (80h), TYPE_2_TAB (40h), ZERO_SCAN (20h),
 *       DEFAULT_TAB_2_ENT_SZ (3), ASC_ONLY_TAB_2_ENT_SZ (2),
 *       XLAT_STR, XLAT_TYPE_1_STR, XLAT_TYPE_2_STR, SET_FLAG_STR
 *   - base/mvdm/dos/v86/cmd/keyb/keybcmd.asm:
 *       SIGNATURE (0FFh,'KEYB   '), SIGNATURE_LENGTH (8),
 *       GET_LANG header read and signature check, ID/LANG/CP pointer scans
 *   - base/mvdm/dos/v86/cmd/keyb/keybcpsd.asm:
 *       SHARED_DATA resident table copy and TABLE_OK activation flag
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy/memset/__multi3).
 *   - Static byte loops and static scratch buffer (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- KEYBOARD.SYS structure sizes (keybsys.inc) ---- */

#define KEYB16_SIG_LEN           8u
#define KEYB16_HEADER_SIZE       28u  /* offsetof(KEYBSYS_HEADER, KH_LANG_PTRS) */
#define KEYB16_ID_PTR_SIZE       6u   /* sizeof(KEYBSYS_ID_PTRS) */
#define KEYB16_LANG_PTR_SIZE     6u   /* sizeof(KEYBSYS_LANG_PTRS) */
#define KEYB16_LANG_ENTRY_SIZE   10u  /* offsetof(KEYBSYS_LANG_ENTRY, KL_CP_PTRS) */
#define KEYB16_CP_PTR_SIZE       6u   /* sizeof(KEYBSYS_CP_PTRS) */

/* Header offsets inside KEYBSYS_HEADER */
#define KH_OFF_SIGNATURE         0u
#define KH_OFF_RESV_1            8u
#define KH_OFF_MAX_COM_SZ        16u
#define KH_OFF_MAX_SPEC_SZ       18u
#define KH_OFF_MAX_LOGIC_SZ      20u
#define KH_OFF_RESV_2            22u
#define KH_OFF_NUM_ID            24u
#define KH_OFF_NUM_LANG          26u
#define KH_OFF_LANG_PTRS         28u

/* ---- keybequ.inc constants ---- */

#define KEYB16_INT_2F_SUB_FUNC   0xADu
#define KEYB16_DLY_15MS          995u
#define KEYB16_MOUSE_OBF         0x20u
#define KEYB16_SCAN_CODE_CMD     0xF0u
#define KEYB16_FILE_BUFFER_SIZE  480u /* 40 * 2 * 6 */

/* ---- keybshar.inc constants ---- */

#define KEYB16_TYPEWRITER_CAPS_LK 0x8000u
#define KEYB16_SHIFTS_TO_LOGIC    0x2000u
#define KEYB16_SWITCHABLE         0x1000u

#define KEYB16_EXT_16             0x8000u
#define KEYB16_EXT_122            0x4000u

#define KEYB16_ASCII_ONLY         0x80u
#define KEYB16_TYPE_2_TAB         0x40u
#define KEYB16_ZERO_SCAN          0x20u
#define KEYB16_DEFAULT_TAB2_SZ    3u
#define KEYB16_ASCII_TAB2_SZ      2u

/* Translation flags passed to keyb16_translate_scancode */
#define KEYB16_FLAG_SHIFT         0x01u
#define KEYB16_FLAG_CTRL          0x02u
#define KEYB16_FLAG_ALT           0x04u
#define KEYB16_FLAG_CAPS          0x08u

/* Dead-key accent IDs */
#define KEYB16_ACCENT_NONE        0u
#define KEYB16_ACCENT_ACUTE       1u  /* ' */
#define KEYB16_ACCENT_GRAVE       2u  /* ` */
#define KEYB16_ACCENT_CIRCUMFLEX  3u  /* ^ */
#define KEYB16_ACCENT_TILDE       4u  /* ~ */
#define KEYB16_ACCENT_UMLAUT      5u  /* " */
#define KEYB16_ACCENT_CEDILLA     6u  /* , */
#define KEYB16_ACCENT_RING        7u  /* o */

/* ---- Static scratch buffer and state ---- */

#define KEYB16_SCRATCH_SIZE       2048u

static uint8_t keyb16_scratch[KEYB16_SCRATCH_SIZE];
static uint32_t keyb16_pending_accent = KEYB16_ACCENT_NONE;
static uint32_t keyb16_table_ok = 0u; /* SHARED_DATA.TABLE_OK (keybcpsd.asm) */

/* KEYBSYS signature bytes: 0FFh,'KEYB   ' (keybsys.inc / keybcmd.asm) */
static const uint8_t keyb16_sig[KEYB16_SIG_LEN] = {
    0xFFu, 'K', 'E', 'Y', 'B', ' ', ' ', ' '
};

/* ---- Low-level byte helpers (no libc imports) ---- */

static uint32_t read_u16_le(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t read_u32_le(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void write_u16_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint8_t ascii_upper(uint32_t c) {
    uint8_t b = (uint8_t)(c & 0xFFu);
    if (b >= (uint8_t)'a' && b <= (uint8_t)'z') {
        return (uint8_t)(b - 32u);
    }
    return b;
}

static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

/* ---- Layout -> default DOS codepage lookup table ---- */

typedef struct {
    uint8_t c0;
    uint8_t c1;
    uint16_t cp;
} keyb16_layout_entry;

static const keyb16_layout_entry keyb16_layouts[] = {
    { 'U', 'S', 437u },
    { 'U', 'K', 850u },
    { 'G', 'B', 850u },
    { 'G', 'R', 850u },
    { 'D', 'E', 850u },
    { 'F', 'R', 850u },
    { 'E', 'S', 850u },
    { 'S', 'P', 850u },
    { 'I', 'T', 850u },
    { 'J', 'P', 932u },
    { 'B', 'R', 850u },
    { 'R', 'U', 866u },
    { 'P', 'L', 852u },
    { 'C', 'Z', 852u },
    { 'C', 'S', 852u },
    { 'H', 'U', 852u },
    { 'S', 'K', 852u },
    { 'S', 'L', 852u },
    { 'D', 'K', 865u },
    { 'D', 'A', 865u },
    { 'N', 'O', 865u },
    { 'S', 'V', 850u },
    { 'S', 'E', 850u },
    { 'F', 'I', 850u },
    { 'S', 'U', 850u },
    { 'N', 'L', 850u },
    { 'B', 'E', 850u },
    { 'P', 'T', 860u },
    { 'P', 'O', 860u },
    { 'S', 'G', 850u },
    { 'S', 'F', 850u },
    { 'C', 'F', 863u },
    { 'T', 'R', 857u },
    { 'E', 'L', 737u },
    { 'G', 'K', 737u },
    { 'H', 'E', 862u },
    { 'B', 'G', 855u },
    { 'R', 'O', 852u },
    { 'Y', 'U', 852u },
    { 'K', 'R', 949u },
    { 'K', 'O', 949u },
    { 'C', 'N', 936u },
    { 'T', 'W', 950u },
    { 'I', 'S', 861u }
};

#define KEYB16_LAYOUT_COUNT (sizeof(keyb16_layouts) / sizeof(keyb16_layouts[0]))

/* ---- Dead-key composition tables (CP437 / CP850) ---- */

typedef struct {
    uint8_t accent;
    uint8_t base_ch;
    uint8_t composed;
    uint8_t cp850_only;
} keyb16_deadkey_entry;

static const keyb16_deadkey_entry keyb16_deadkeys[] = {
    /* Acute */
    { KEYB16_ACCENT_ACUTE, 'a', 0xA0u, 0u },
    { KEYB16_ACCENT_ACUTE, 'e', 0x82u, 0u },
    { KEYB16_ACCENT_ACUTE, 'i', 0xA1u, 0u },
    { KEYB16_ACCENT_ACUTE, 'o', 0xA2u, 0u },
    { KEYB16_ACCENT_ACUTE, 'u', 0xA3u, 0u },
    { KEYB16_ACCENT_ACUTE, 'y', 0xECu, 1u },
    { KEYB16_ACCENT_ACUTE, 'E', 0x90u, 0u },
    { KEYB16_ACCENT_ACUTE, 'A', 0xB5u, 1u },
    { KEYB16_ACCENT_ACUTE, 'I', 0xD6u, 1u },
    { KEYB16_ACCENT_ACUTE, 'O', 0xE0u, 1u },
    { KEYB16_ACCENT_ACUTE, 'U', 0xE9u, 1u },
    { KEYB16_ACCENT_ACUTE, 'Y', 0xEDu, 1u },
    /* Grave */
    { KEYB16_ACCENT_GRAVE, 'a', 0x85u, 0u },
    { KEYB16_ACCENT_GRAVE, 'e', 0x8Au, 0u },
    { KEYB16_ACCENT_GRAVE, 'i', 0x8Du, 0u },
    { KEYB16_ACCENT_GRAVE, 'o', 0x95u, 0u },
    { KEYB16_ACCENT_GRAVE, 'u', 0x97u, 0u },
    { KEYB16_ACCENT_GRAVE, 'A', 0xB7u, 1u },
    { KEYB16_ACCENT_GRAVE, 'E', 0xD4u, 1u },
    { KEYB16_ACCENT_GRAVE, 'I', 0xDEu, 1u },
    { KEYB16_ACCENT_GRAVE, 'O', 0xE3u, 1u },
    { KEYB16_ACCENT_GRAVE, 'U', 0xEBu, 1u },
    /* Circumflex */
    { KEYB16_ACCENT_CIRCUMFLEX, 'a', 0x83u, 0u },
    { KEYB16_ACCENT_CIRCUMFLEX, 'e', 0x88u, 0u },
    { KEYB16_ACCENT_CIRCUMFLEX, 'i', 0x8Cu, 0u },
    { KEYB16_ACCENT_CIRCUMFLEX, 'o', 0x93u, 0u },
    { KEYB16_ACCENT_CIRCUMFLEX, 'u', 0x96u, 0u },
    { KEYB16_ACCENT_CIRCUMFLEX, 'A', 0xB6u, 1u },
    { KEYB16_ACCENT_CIRCUMFLEX, 'E', 0xD2u, 1u },
    { KEYB16_ACCENT_CIRCUMFLEX, 'I', 0xD7u, 1u },
    { KEYB16_ACCENT_CIRCUMFLEX, 'O', 0xE2u, 1u },
    { KEYB16_ACCENT_CIRCUMFLEX, 'U', 0xEAu, 1u },
    /* Tilde */
    { KEYB16_ACCENT_TILDE, 'n', 0xA4u, 0u },
    { KEYB16_ACCENT_TILDE, 'N', 0xA5u, 0u },
    { KEYB16_ACCENT_TILDE, 'a', 0xC6u, 1u },
    { KEYB16_ACCENT_TILDE, 'A', 0xC7u, 1u },
    { KEYB16_ACCENT_TILDE, 'o', 0xE4u, 1u },
    { KEYB16_ACCENT_TILDE, 'O', 0xE5u, 1u },
    /* Umlaut / diaeresis */
    { KEYB16_ACCENT_UMLAUT, 'a', 0x84u, 0u },
    { KEYB16_ACCENT_UMLAUT, 'e', 0x89u, 0u },
    { KEYB16_ACCENT_UMLAUT, 'i', 0x8Bu, 0u },
    { KEYB16_ACCENT_UMLAUT, 'o', 0x94u, 0u },
    { KEYB16_ACCENT_UMLAUT, 'u', 0x81u, 0u },
    { KEYB16_ACCENT_UMLAUT, 'y', 0x98u, 0u },
    { KEYB16_ACCENT_UMLAUT, 'A', 0x8Eu, 0u },
    { KEYB16_ACCENT_UMLAUT, 'O', 0x99u, 0u },
    { KEYB16_ACCENT_UMLAUT, 'U', 0x9Au, 0u },
    { KEYB16_ACCENT_UMLAUT, 'E', 0xD3u, 1u },
    { KEYB16_ACCENT_UMLAUT, 'I', 0xD8u, 1u },
    /* Cedilla */
    { KEYB16_ACCENT_CEDILLA, 'c', 0x87u, 0u },
    { KEYB16_ACCENT_CEDILLA, 'C', 0x80u, 0u },
    /* Ring */
    { KEYB16_ACCENT_RING, 'a', 0x86u, 0u },
    { KEYB16_ACCENT_RING, 'A', 0x8Fu, 0u }
};

#define KEYB16_DEADKEY_COUNT (sizeof(keyb16_deadkeys) / sizeof(keyb16_deadkeys[0]))

/* ---- US XT/AT Set 1 scancode translation tables ---- */

static const uint8_t keyb16_us_normal[58] = {
    0u, 0x1Bu, '1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-', '=', 0x08u, 0x09u,
    'q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', '[', ']', 0x0Du, 0u,
    'a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', ';', '\'', '`', 0u, '\\',
    'z', 'x', 'c', 'v', 'b', 'n', 'm', ',', '.', '/', 0u, '*', 0u, ' '
};

static const uint8_t keyb16_us_shift[58] = {
    0u, 0x1Bu, '!', '@', '#', '$', '%', '^', '&', '*', '(', ')', '_', '+', 0x08u, 0x0Fu,
    'Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P', '{', '}', 0x0Du, 0u,
    'A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L', ':', '"', '~', 0u, '|',
    'Z', 'X', 'C', 'V', 'B', 'N', 'M', '<', '>', '?', 0u, '*', 0u, ' '
};

/* ---- Exported scratch / constant helpers ---- */

WASM_EXPORT uint8_t *keyb16_get_buf(void) {
    return keyb16_scratch;
}

WASM_EXPORT uint32_t keyb16_get_buf_size(void) {
    return KEYB16_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t keyb16_header_size(void) {
    return KEYB16_HEADER_SIZE;
}

WASM_EXPORT uint32_t keyb16_id_ptr_size(void) {
    return KEYB16_ID_PTR_SIZE;
}

WASM_EXPORT uint32_t keyb16_lang_ptr_size(void) {
    return KEYB16_LANG_PTR_SIZE;
}

WASM_EXPORT uint32_t keyb16_lang_entry_size(void) {
    return KEYB16_LANG_ENTRY_SIZE;
}

WASM_EXPORT uint32_t keyb16_cp_ptr_size(void) {
    return KEYB16_CP_PTR_SIZE;
}

WASM_EXPORT uint32_t keyb16_int2f_subfunc(void) {
    return KEYB16_INT_2F_SUB_FUNC;
}

WASM_EXPORT uint32_t keyb16_special_flag_mask(uint32_t which) {
    switch (which) {
        case 0u: return KEYB16_TYPEWRITER_CAPS_LK;
        case 1u: return KEYB16_SHIFTS_TO_LOGIC;
        case 2u: return KEYB16_SWITCHABLE;
        case 3u: return KEYB16_EXT_16;
        case 4u: return KEYB16_EXT_122;
        default: return 0u;
    }
}

WASM_EXPORT void keyb16_set_table_ok(uint32_t ok) {
    keyb16_table_ok = ok ? 1u : 0u;
}

WASM_EXPORT uint32_t keyb16_get_table_ok(void) {
    return keyb16_table_ok;
}

/* ---- KEYBOARD.SYS header encode / decode / validate ---- */

WASM_EXPORT uint32_t keyb16_header_encode(
    uint8_t *out,
    uint32_t out_len,
    uint32_t max_com_sz,
    uint32_t max_spec_sz,
    uint32_t max_logic_sz,
    uint32_t num_id,
    uint32_t num_lang
) {
    uint32_t i;
    if (!out || out_len < KEYB16_HEADER_SIZE) {
        return 0u;
    }
    if (max_com_sz > 0xFFFFu || max_spec_sz > 0xFFFFu ||
        max_logic_sz > 0xFFFFu || num_id > 0xFFFFu || num_lang > 0xFFFFu) {
        return 0u;
    }

    zero_bytes(out, KEYB16_HEADER_SIZE);
    for (i = 0u; i < KEYB16_SIG_LEN; i++) {
        out[KH_OFF_SIGNATURE + i] = keyb16_sig[i];
    }
    write_u16_le(out + KH_OFF_MAX_COM_SZ, max_com_sz);
    write_u16_le(out + KH_OFF_MAX_SPEC_SZ, max_spec_sz);
    write_u16_le(out + KH_OFF_MAX_LOGIC_SZ, max_logic_sz);
    write_u16_le(out + KH_OFF_RESV_2, 0u);
    write_u16_le(out + KH_OFF_NUM_ID, num_id);
    write_u16_le(out + KH_OFF_NUM_LANG, num_lang);
    return KEYB16_HEADER_SIZE;
}

WASM_EXPORT uint32_t keyb16_header_validate(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    uint32_t num_id;
    uint32_t num_lang;
    uint32_t lang_bytes;
    uint32_t id_bytes;

    if (!buf || len < KEYB16_HEADER_SIZE) {
        return 0u;
    }
    for (i = 0u; i < KEYB16_SIG_LEN; i++) {
        if (buf[KH_OFF_SIGNATURE + i] != keyb16_sig[i]) {
            return 0u;
        }
    }

    num_id = read_u16_le(buf + KH_OFF_NUM_ID);
    num_lang = read_u16_le(buf + KH_OFF_NUM_LANG);

    /* Guard against 32-bit overflow when computing table spans. */
    lang_bytes = num_lang * KEYB16_LANG_PTR_SIZE;
    id_bytes = num_id * KEYB16_ID_PTR_SIZE;
    if (lang_bytes > 0xFFFF0000u || id_bytes > 0xFFFF0000u) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t keyb16_header_lang_table_offset(void) {
    return KH_OFF_LANG_PTRS;
}

WASM_EXPORT uint32_t keyb16_header_id_table_offset(const uint8_t *buf, uint32_t len) {
    uint32_t num_lang;
    if (!keyb16_header_validate(buf, len)) {
        return 0u;
    }
    num_lang = read_u16_le(buf + KH_OFF_NUM_LANG);
    return KH_OFF_LANG_PTRS + num_lang * KEYB16_LANG_PTR_SIZE;
}

WASM_EXPORT uint32_t keyb16_header_get_field(
    const uint8_t *buf,
    uint32_t len,
    uint32_t field_id
) {
    if (!keyb16_header_validate(buf, len)) {
        return 0xFFFFFFFFu;
    }
    switch (field_id) {
        case 0u: return read_u16_le(buf + KH_OFF_MAX_COM_SZ);
        case 1u: return read_u16_le(buf + KH_OFF_MAX_SPEC_SZ);
        case 2u: return read_u16_le(buf + KH_OFF_MAX_LOGIC_SZ);
        case 3u: return read_u16_le(buf + KH_OFF_RESV_2);
        case 4u: return read_u16_le(buf + KH_OFF_NUM_ID);
        case 5u: return read_u16_le(buf + KH_OFF_NUM_LANG);
        default: return 0xFFFFFFFFu;
    }
}

WASM_EXPORT uint32_t keyb16_encode_lang_ptr(
    uint8_t *out,
    uint32_t out_len,
    uint32_t c0,
    uint32_t c1,
    uint32_t entry_ptr
) {
    if (!out || out_len < KEYB16_LANG_PTR_SIZE) {
        return 0u;
    }
    out[0] = ascii_upper(c0);
    out[1] = ascii_upper(c1);
    write_u32_le(out + 2u, entry_ptr);
    return KEYB16_LANG_PTR_SIZE;
}

WASM_EXPORT uint32_t keyb16_encode_id_ptr(
    uint8_t *out,
    uint32_t out_len,
    uint32_t id_code,
    uint32_t lang_ptr
) {
    if (!out || out_len < KEYB16_ID_PTR_SIZE) {
        return 0u;
    }
    write_u16_le(out, id_code & 0xFFFFu);
    write_u32_le(out + 2u, lang_ptr);
    return KEYB16_ID_PTR_SIZE;
}

WASM_EXPORT uint32_t keyb16_find_lang_ptr(
    const uint8_t *buf,
    uint32_t len,
    uint32_t c0,
    uint32_t c1
) {
    uint32_t num_lang;
    uint32_t i;
    uint8_t u0;
    uint8_t u1;

    if (!keyb16_header_validate(buf, len)) {
        return 0u;
    }
    num_lang = read_u16_le(buf + KH_OFF_NUM_LANG);
    u0 = ascii_upper(c0);
    u1 = ascii_upper(c1);

    for (i = 0u; i < num_lang; i++) {
        uint32_t off = KH_OFF_LANG_PTRS + i * KEYB16_LANG_PTR_SIZE;
        if (off + KEYB16_LANG_PTR_SIZE > len) {
            return 0u;
        }
        if (ascii_upper(buf[off]) == u0 && ascii_upper(buf[off + 1u]) == u1) {
            return read_u32_le(buf + off + 2u);
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t keyb16_find_id_ptr(
    const uint8_t *buf,
    uint32_t len,
    uint32_t id_code
) {
    uint32_t num_id;
    uint32_t base;
    uint32_t i;
    uint32_t target;

    if (!keyb16_header_validate(buf, len)) {
        return 0u;
    }
    num_id = read_u16_le(buf + KH_OFF_NUM_ID);
    base = keyb16_header_id_table_offset(buf, len);
    target = id_code & 0xFFFFu;

    for (i = 0u; i < num_id; i++) {
        uint32_t off = base + i * KEYB16_ID_PTR_SIZE;
        if (off + KEYB16_ID_PTR_SIZE > len) {
            return 0u;
        }
        if (read_u16_le(buf + off) == target) {
            return read_u32_le(buf + off + 2u);
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t keyb16_find_cp_ptr(
    const uint8_t *buf,
    uint32_t len,
    uint32_t lang_entry_off,
    uint32_t codepage
) {
    uint32_t num_cp;
    uint32_t i;
    uint32_t target;

    if (!buf || lang_entry_off > len || len - lang_entry_off < KEYB16_LANG_ENTRY_SIZE) {
        return 0u;
    }
    num_cp = (uint32_t)buf[lang_entry_off + 9u];
    target = codepage & 0xFFFFu;

    for (i = 0u; i < num_cp; i++) {
        uint32_t off = lang_entry_off + KEYB16_LANG_ENTRY_SIZE + i * KEYB16_CP_PTR_SIZE;
        if (off + KEYB16_CP_PTR_SIZE > len) {
            return 0u;
        }
        if (read_u16_le(buf + off) == target) {
            return read_u32_le(buf + off + 2u);
        }
    }
    return 0u;
}

/* ---- Two-letter layout -> default DOS codepage lookup ---- */

WASM_EXPORT uint32_t keyb16_layout_count(void) {
    return (uint32_t)KEYB16_LAYOUT_COUNT;
}

WASM_EXPORT uint32_t keyb16_layout_code_at(uint32_t index) {
    if (index >= KEYB16_LAYOUT_COUNT) {
        return 0u;
    }
    return (uint32_t)keyb16_layouts[index].c0 |
           ((uint32_t)keyb16_layouts[index].c1 << 8);
}

WASM_EXPORT uint32_t keyb16_layout_cp_at(uint32_t index) {
    if (index >= KEYB16_LAYOUT_COUNT) {
        return 0u;
    }
    return (uint32_t)keyb16_layouts[index].cp;
}

WASM_EXPORT uint32_t keyb16_layout_to_codepage(uint32_t c0, uint32_t c1) {
    uint8_t u0 = ascii_upper(c0);
    uint8_t u1 = ascii_upper(c1);
    uint32_t i;

    for (i = 0u; i < KEYB16_LAYOUT_COUNT; i++) {
        if (keyb16_layouts[i].c0 == u0 && keyb16_layouts[i].c1 == u1) {
            return (uint32_t)keyb16_layouts[i].cp;
        }
    }
    return 0u;
}

/* ---- Dead-key accent composition and state helpers ---- */

static uint8_t accent_standalone_ascii(uint32_t accent) {
    switch (accent) {
        case KEYB16_ACCENT_ACUTE:      return '\'';
        case KEYB16_ACCENT_GRAVE:      return '`';
        case KEYB16_ACCENT_CIRCUMFLEX: return '^';
        case KEYB16_ACCENT_TILDE:      return '~';
        case KEYB16_ACCENT_UMLAUT:     return '"';
        case KEYB16_ACCENT_CEDILLA:    return ',';
        case KEYB16_ACCENT_RING:       return 'o';
        default:                       return 0u;
    }
}

WASM_EXPORT uint32_t keyb16_deadkey_compose(
    uint32_t accent,
    uint32_t base_ch,
    uint32_t codepage
) {
    uint8_t acc = (uint8_t)(accent & 0xFFu);
    uint8_t ch = (uint8_t)(base_ch & 0xFFu);
    uint32_t is_cp437 = (codepage == 437u) ? 1u : 0u;
    uint32_t i;

    if (acc == KEYB16_ACCENT_NONE) {
        return 0u;
    }

    /* Default to CP850 when codepage is 0 or 850; restrict CP850-only entries on CP437. */
    for (i = 0u; i < KEYB16_DEADKEY_COUNT; i++) {
        if (keyb16_deadkeys[i].accent == acc && keyb16_deadkeys[i].base_ch == ch) {
            if (is_cp437 && keyb16_deadkeys[i].cp850_only) {
                return 0u;
            }
            return (uint32_t)keyb16_deadkeys[i].composed;
        }
    }
    return 0u;
}

WASM_EXPORT void keyb16_deadkey_reset(void) {
    keyb16_pending_accent = KEYB16_ACCENT_NONE;
}

WASM_EXPORT uint32_t keyb16_deadkey_get_state(void) {
    return keyb16_pending_accent;
}

/*
 * Feed either a dead key (is_dead_key != 0, accent_or_ch = accent ID 1..7)
 * or a normal character (is_dead_key == 0, accent_or_ch = ASCII byte).
 * Return value:
 *   0           : dead key latched, waiting for next character
 *   1..255      : emitted single byte (normal or composed CP437/CP850 byte)
 *   0x10000|b   : invalid accent + base combination; caller should emit
 *                 standalone accent byte in bits 8..15 followed by base byte b.
 */
WASM_EXPORT uint32_t keyb16_deadkey_step(
    uint32_t accent_or_ch,
    uint32_t is_dead_key,
    uint32_t codepage
) {
    uint32_t pending = keyb16_pending_accent;

    if (is_dead_key) {
        uint32_t acc = accent_or_ch & 0xFFu;
        if (pending != KEYB16_ACCENT_NONE && pending == acc) {
            uint8_t s = accent_standalone_ascii(acc);
            keyb16_pending_accent = KEYB16_ACCENT_NONE;
            return (uint32_t)s;
        }
        keyb16_pending_accent = acc;
        return 0u;
    }

    {
        uint8_t ch = (uint8_t)(accent_or_ch & 0xFFu);
        if (pending == KEYB16_ACCENT_NONE) {
            return (uint32_t)ch;
        }
        keyb16_pending_accent = KEYB16_ACCENT_NONE;
        if (ch == ' ') {
            return (uint32_t)accent_standalone_ascii(pending);
        }
        {
            uint32_t composed = keyb16_deadkey_compose(pending, ch, codepage);
            if (composed != 0u) {
                return composed;
            }
            return 0x10000u
                 | ((uint32_t)accent_standalone_ascii(pending) << 8)
                 | (uint32_t)ch;
        }
    }
}

/* ---- XLAT_STR table matcher (keybshar.inc) ---- */

/*
 * Matches a scancode against a KEYB XLAT_STR table:
 *   offset 0..1: XLAT_TAB_SIZE (total bytes including header)
 *   offset 2   : XLAT_OPTIONS (ASCII_ONLY=0x80, TYPE_2_TAB=0x40, ZERO_SCAN=0x20)
 *
 * Returns:
 *   0 on no match / invalid table
 *   0x10000u | (out_scan << 8) | ascii on match
 */
WASM_EXPORT uint32_t keyb16_xlat_match_table(
    const uint8_t *tbl,
    uint32_t tbl_len,
    uint32_t scancode
) {
    uint32_t tab_size;
    uint8_t opts;
    uint8_t scan = (uint8_t)(scancode & 0xFFu);
    uint32_t ascii_only;
    uint32_t zero_scan;

    if (!tbl || tbl_len < 3u) {
        return 0u;
    }
    tab_size = read_u16_le(tbl);
    if (tab_size < 4u || tab_size > tbl_len) {
        return 0u;
    }
    opts = tbl[2u];
    ascii_only = (opts & KEYB16_ASCII_ONLY) ? 1u : 0u;
    zero_scan = (opts & KEYB16_ZERO_SCAN) ? 1u : 0u;

    if (opts & KEYB16_TYPE_2_TAB) {
        uint32_t num;
        uint32_t ent_sz = ascii_only ? KEYB16_ASCII_TAB2_SZ : KEYB16_DEFAULT_TAB2_SZ;
        uint32_t i;

        num = (uint32_t)tbl[3u];
        for (i = 0u; i < num; i++) {
            uint32_t off = 4u + i * ent_sz;
            if (off + ent_sz > tab_size) {
                return 0u;
            }
            if (tbl[off] == scan) {
                uint8_t out_ascii = tbl[off + 1u];
                uint8_t out_scan = zero_scan ? 0u : (ascii_only ? scan : tbl[off + 2u]);
                return 0x10000u | ((uint32_t)out_scan << 8) | (uint32_t)out_ascii;
            }
        }
        return 0u;
    } else {
        uint8_t scan_lo;
        uint8_t scan_hi;
        uint32_t ent_sz = ascii_only ? 1u : 2u;
        uint32_t idx;
        uint32_t off;
        uint8_t out_ascii;
        uint8_t out_scan;

        if (tab_size < 5u) {
            return 0u;
        }
        scan_lo = tbl[3u];
        scan_hi = tbl[4u];
        if (scan < scan_lo || scan > scan_hi) {
            return 0u;
        }
        idx = (uint32_t)(scan - scan_lo);
        off = 5u + idx * ent_sz;
        if (off + ent_sz > tab_size) {
            return 0u;
        }
        out_ascii = tbl[off];
        out_scan = zero_scan ? 0u : (ascii_only ? scan : tbl[off + 1u]);
        return 0x10000u | ((uint32_t)out_scan << 8) | (uint32_t)out_ascii;
    }
}

/* ---- Key translation helper (scancode + shift/ctrl/alt/caps -> INT 16h AX) ---- */

static uint32_t is_alpha_scancode(uint8_t base_ch) {
    return (base_ch >= 'a' && base_ch <= 'z') ? 1u : 0u;
}

/*
 * Returns INT 16h-style AX word: (out_scan << 8) | out_ascii.
 * Returns 0 if scancode produces no character/extended key (e.g. modifier only).
 */
WASM_EXPORT uint32_t keyb16_translate_scancode(
    uint32_t scancode,
    uint32_t flags,
    uint32_t codepage
) {
    uint8_t scan = (uint8_t)(scancode & 0xFFu);
    uint32_t shift = (flags & KEYB16_FLAG_SHIFT) ? 1u : 0u;
    uint32_t ctrl = (flags & KEYB16_FLAG_CTRL) ? 1u : 0u;
    uint32_t alt = (flags & KEYB16_FLAG_ALT) ? 1u : 0u;
    uint32_t caps = (flags & KEYB16_FLAG_CAPS) ? 1u : 0u;

    (void)codepage;

    /* Function keys F1..F10 (0x3B..0x44) */
    if (scan >= 0x3Bu && scan <= 0x44u) {
        uint8_t base = (uint8_t)(scan - 0x3Bu);
        if (alt) {
            return ((uint32_t)(0x68u + base) << 8);
        }
        if (ctrl) {
            return ((uint32_t)(0x5Eu + base) << 8);
        }
        if (shift) {
            return ((uint32_t)(0x54u + base) << 8);
        }
        return ((uint32_t)scan << 8);
    }

    /* Navigation extended keys (Home, Up, PgUp, Left, Right, End, Down, PgDn, Ins, Del) */
    if (scan == 0x47u || scan == 0x48u || scan == 0x49u ||
        scan == 0x4Bu || scan == 0x4Du || scan == 0x4Fu ||
        scan == 0x50u || scan == 0x51u || scan == 0x52u || scan == 0x53u) {
        if (ctrl) {
            switch (scan) {
                case 0x47u: return 0x7700u; /* Ctrl+Home */
                case 0x49u: return 0x8400u; /* Ctrl+PgUp */
                case 0x4Bu: return 0x7300u; /* Ctrl+Left */
                case 0x4Du: return 0x7400u; /* Ctrl+Right */
                case 0x4Fu: return 0x7500u; /* Ctrl+End */
                case 0x51u: return 0x7600u; /* Ctrl+PgDn */
                default:    break;
            }
        }
        return ((uint32_t)scan << 8);
    }

    if (scan >= 58u) {
        return 0u;
    }

    {
        uint8_t norm = keyb16_us_normal[scan];
        if (norm == 0u) {
            return 0u;
        }

        if (alt) {
            /* Alt + printable key emits extended keycode (AL=0, AH=scancode) */
            return ((uint32_t)scan << 8);
        }

        if (ctrl) {
            if (is_alpha_scancode(norm)) {
                return ((uint32_t)scan << 8) | (uint32_t)(norm - 'a' + 1u);
            }
            if (scan == 0x03u) { /* Ctrl+2 -> NUL with scan 0x03 */
                return 0x0300u;
            }
            if (scan == 0x07u) { /* Ctrl+6 -> RS */
                return ((uint32_t)scan << 8) | 0x1Eu;
            }
            if (scan == 0x0Cu) { /* Ctrl+- -> US */
                return ((uint32_t)scan << 8) | 0x1Fu;
            }
            if (scan == 0x1Au) { /* Ctrl+[ -> ESC */
                return ((uint32_t)scan << 8) | 0x1Bu;
            }
            if (scan == 0x1Bu) { /* Ctrl+] -> GS */
                return ((uint32_t)scan << 8) | 0x1Du;
            }
            if (scan == 0x2Bu) { /* Ctrl+\ -> FS */
                return ((uint32_t)scan << 8) | 0x1Cu;
            }
            if (scan == 0x1Cu) { /* Ctrl+Enter -> LF */
                return ((uint32_t)scan << 8) | 0x0Au;
            }
            if (scan == 0x0Eu) { /* Ctrl+Backspace -> DEL */
                return ((uint32_t)scan << 8) | 0x7Fu;
            }
            return 0u;
        }

        {
            uint32_t use_shift = shift;
            if (is_alpha_scancode(norm) && caps) {
                use_shift = shift ^ 1u;
            }
            {
                uint8_t ch = use_shift ? keyb16_us_shift[scan] : norm;
                return ((uint32_t)scan << 8) | (uint32_t)ch;
            }
        }
    }
}
