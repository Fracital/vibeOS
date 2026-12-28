/*
 * Standalone freestanding wasm32 IBM PC / i8042 PS/2 Scan Code Set 1 <-> Set 2
 * <-> USB HID Usage Page 0x07 keyboard translator, streaming decoder state
 * machine, modifier/LED tracker, and 0xF3 typematic encoder/decoder.
 *
 * Specifications & origins:
 *   - IBM PC AT Technical Reference & i8042 PS/2 Controller Interface:
 *       Scan Code Set 1 (XT / translated i8042 output, port 0x60)
 *       Scan Code Set 2 (AT native keyboard output, default on reset)
 *       Prefix bytes: 0xE0 (extended), 0xF0 (Set 2 break), 0xE1 (Pause/Break)
 *       Fake Shift sequences: E0 2A / E0 36 (Set 1), E0 12 / E0 59 (Set 2)
 *       Command 0xED: Set/Reset Mode Indicators (bit 0 Scroll, bit 1 Num, bit 2 Caps)
 *       Command 0xF3: Set Typematic Rate/Delay (bits 0..4 rate, bits 5..6 delay, bit 7 = 0)
 *   - USB HID Usage Tables for Universal Serial Bus (HID) Version 1.5:
 *       Section 10, Keyboard/Keypad Page (0x07), Usages 0x04..0x73, 0xE0..0xE7
 *   - vibeOS keyboard backing module:
 *       Used alongside rust/crates/vibe-dev/src/memory.rs (i8042) and
 *       src/dos/vibeDosWorkerEntry.ts (hardware scancode input path).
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
typedef int32_t  INT32;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Module version & static scratch buffers ---- */

#define PS2_MODULE_VERSION              0x00010000u
#define PS2_SCRATCH_SIZE                4096u
#define PS2_OUT_SIZE                    4096u

static BYTE g_ps2_scratch[PS2_SCRATCH_SIZE];
static BYTE g_ps2_out[PS2_OUT_SIZE];

/* ---- Return / error codes ---- */

#define PS2_OK                          0
#define PS2_ERR_NULL                    (-1)
#define PS2_ERR_SIZE                    (-2)
#define PS2_ERR_BAD_PARAM               (-3)
#define PS2_ERR_BAD_SEQ                 (-4)

/* ---- Scan code modes ---- */

#define PS2_MODE_SET1                   1u
#define PS2_MODE_SET2                   2u

/* ---- Prefix codes for packed 16-bit returns ---- */

#define PS2_PREFIX_NONE                 0u
#define PS2_PREFIX_E0                   1u
#define PS2_PREFIX_E1                   2u

/* ---- Event flags (bits 16..23 of packed event DWORD) ---- */

#define PS2_EV_EXTENDED                 0x01u
#define PS2_EV_RELEASE                  0x02u
#define PS2_EV_PAUSE                    0x04u
#define PS2_EV_PRTSCN                   0x08u
#define PS2_EV_FAKE_SHIFT               0x10u

/* ---- Modifier bitmask (matches USB HID boot report byte 0) ---- */

#define PS2_MOD_LCTRL                   0x01u
#define PS2_MOD_LSHIFT                  0x02u
#define PS2_MOD_LALT                    0x04u
#define PS2_MOD_LGUI                    0x08u
#define PS2_MOD_RCTRL                   0x10u
#define PS2_MOD_RSHIFT                  0x20u
#define PS2_MOD_RALT                    0x40u
#define PS2_MOD_RGUI                    0x80u

/* ---- LED bitmask (matches PS/2 0xED Set LEDs command) ---- */

#define PS2_LED_SCROLL                  0x01u
#define PS2_LED_NUM                     0x02u
#define PS2_LED_CAPS                    0x04u

/* ---- Typematic defaults ---- */

#define PS2_TYPEMATIC_DEFAULT           0x2Bu /* 500 ms delay, 10.9 Hz */

/* ---- Decoder FSM states ---- */

#define PS2_ST_IDLE                     0u
#define PS2_ST_E0                       1u
#define PS2_ST_F0                       2u
#define PS2_ST_E0_F0                    3u
#define PS2_ST_E1_1                     4u
#define PS2_ST_E1_2                     5u
#define PS2_ST_E1_3                     6u
#define PS2_ST_E1_4                     7u
#define PS2_ST_E1_5                     8u
#define PS2_ST_E1_6                     9u
#define PS2_ST_E1_7                     10u

/* ---- Freestanding memory helper (volatile to prevent builtin folding) ---- */

INTERNAL void ps2_zero(BYTE *dst, DWORD len) {
    volatile BYTE *p = (volatile BYTE *)dst;
    DWORD i;
    for (i = 0; i < len; i++) {
        p[i] = 0;
    }
}

/*
 * Canonical base (non-extended) Set 2 -> Set 1 table (indexed by Set 2 byte).
 * 0x00 means unmapped.
 */
static const BYTE g_set2_to_set1[256] = {
    /* 0x00 */ 0x00, 0x43, 0x00, 0x3F, 0x3D, 0x3B, 0x3C, 0x58,
    /* 0x08 */ 0x00, 0x44, 0x42, 0x40, 0x3E, 0x0F, 0x29, 0x00,
    /* 0x10 */ 0x00, 0x38, 0x2A, 0x70, 0x1D, 0x10, 0x02, 0x00,
    /* 0x18 */ 0x00, 0x00, 0x2C, 0x1F, 0x1E, 0x11, 0x03, 0x00,
    /* 0x20 */ 0x00, 0x2E, 0x2D, 0x20, 0x12, 0x05, 0x04, 0x00,
    /* 0x28 */ 0x00, 0x39, 0x2F, 0x21, 0x14, 0x13, 0x06, 0x00,
    /* 0x30 */ 0x00, 0x31, 0x30, 0x23, 0x22, 0x15, 0x07, 0x00,
    /* 0x38 */ 0x00, 0x00, 0x32, 0x24, 0x16, 0x08, 0x09, 0x00,
    /* 0x40 */ 0x00, 0x33, 0x25, 0x17, 0x18, 0x0B, 0x0A, 0x00,
    /* 0x48 */ 0x00, 0x34, 0x35, 0x26, 0x27, 0x19, 0x0C, 0x00,
    /* 0x50 */ 0x00, 0x73, 0x28, 0x00, 0x1A, 0x0D, 0x00, 0x00,
    /* 0x58 */ 0x3A, 0x36, 0x1C, 0x1B, 0x00, 0x2B, 0x00, 0x00,
    /* 0x60 */ 0x00, 0x56, 0x00, 0x00, 0x7B, 0x00, 0x0E, 0x79,
    /* 0x68 */ 0x00, 0x4F, 0x7D, 0x4B, 0x47, 0x00, 0x00, 0x00,
    /* 0x70 */ 0x52, 0x53, 0x50, 0x4C, 0x4D, 0x48, 0x01, 0x45,
    /* 0x78 */ 0x57, 0x4E, 0x51, 0x4A, 0x37, 0x49, 0x46, 0x00,
    /* 0x80 */ 0x00, 0x00, 0x00, 0x41, 0x54, 0x00, 0x00, 0x00,
    /* 0x88..0xFF all 0 (120 entries) */
    0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0,
    0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0, 0,0,0,0,0,0,0,0
};

/*
 * Canonical base (non-extended) Set 1 -> Set 2 table (indexed by Set 1 byte).
 * 0x00 means unmapped.
 */
static const BYTE g_set1_to_set2[128] = {
    /* 0x00 */ 0x00, 0x76, 0x16, 0x1E, 0x26, 0x25, 0x2E, 0x36,
    /* 0x08 */ 0x3D, 0x3E, 0x46, 0x45, 0x4E, 0x55, 0x66, 0x0D,
    /* 0x10 */ 0x15, 0x1D, 0x24, 0x2D, 0x2C, 0x35, 0x3C, 0x43,
    /* 0x18 */ 0x44, 0x4D, 0x54, 0x5B, 0x5A, 0x14, 0x1C, 0x1B,
    /* 0x20 */ 0x23, 0x2B, 0x34, 0x33, 0x3B, 0x42, 0x4B, 0x4C,
    /* 0x28 */ 0x52, 0x0E, 0x12, 0x5D, 0x1A, 0x22, 0x21, 0x2A,
    /* 0x30 */ 0x32, 0x31, 0x3A, 0x41, 0x49, 0x4A, 0x59, 0x7C,
    /* 0x38 */ 0x11, 0x29, 0x58, 0x05, 0x06, 0x04, 0x0C, 0x03,
    /* 0x40 */ 0x0B, 0x83, 0x0A, 0x01, 0x09, 0x77, 0x7E, 0x6C,
    /* 0x48 */ 0x75, 0x7D, 0x7B, 0x6B, 0x73, 0x74, 0x79, 0x69,
    /* 0x50 */ 0x72, 0x7A, 0x70, 0x71, 0x84, 0x00, 0x61, 0x78,
    /* 0x58 */ 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    /* 0x60 */ 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    /* 0x68 */ 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    /* 0x70 */ 0x13, 0x00, 0x00, 0x51, 0x00, 0x00, 0x00, 0x00,
    /* 0x78 */ 0x00, 0x67, 0x00, 0x64, 0x00, 0x6A, 0x00, 0x00
};

/*
 * Extended (0xE0 prefix) Set 2 <-> Set 1 pairs.
 * Includes navigation cluster, arrows, numpad Enter/Slash, modifiers, GUI/Menu,
 * PrintScreen (0x7C <-> 0x37), Break (0x7E <-> 0x46), Power/Sleep/Wake, and
 * multimedia/WWW keys.
 */
typedef struct {
    BYTE set1;
    BYTE set2;
} PS2_PAIR;

static const PS2_PAIR g_ext_pairs[] = {
    /* Navigation & arrows */
    { 0x47, 0x6C }, /* Home */
    { 0x48, 0x75 }, /* Up Arrow */
    { 0x49, 0x7D }, /* Page Up */
    { 0x4B, 0x6B }, /* Left Arrow */
    { 0x4D, 0x74 }, /* Right Arrow */
    { 0x4F, 0x69 }, /* End */
    { 0x50, 0x72 }, /* Down Arrow */
    { 0x51, 0x7A }, /* Page Down */
    { 0x52, 0x70 }, /* Insert */
    { 0x53, 0x71 }, /* Delete */
    /* Numpad extended */
    { 0x1C, 0x5A }, /* KP Enter */
    { 0x35, 0x4A }, /* KP / */
    /* Modifiers & GUI */
    { 0x1D, 0x14 }, /* Right Ctrl */
    { 0x38, 0x11 }, /* Right Alt (AltGr) */
    { 0x5B, 0x1F }, /* Left Win / GUI */
    { 0x5C, 0x27 }, /* Right Win / GUI */
    { 0x5D, 0x2F }, /* Menu / Apps */
    /* Fake shift bytes */
    { 0x2A, 0x12 }, /* Fake LShift */
    { 0x36, 0x59 }, /* Fake RShift */
    /* PrintScreen & Ctrl+Break */
    { 0x37, 0x7C }, /* Print Screen */
    { 0x46, 0x7E }, /* Ctrl+Break */
    /* ACPI Power / Sleep / Wake */
    { 0x5E, 0x37 }, /* Power */
    { 0x5F, 0x3F }, /* Sleep */
    { 0x63, 0x5E }, /* Wake */
    /* Multimedia & WWW */
    { 0x10, 0x15 }, /* Prev Track */
    { 0x19, 0x4D }, /* Next Track */
    { 0x20, 0x23 }, /* Mute */
    { 0x21, 0x2B }, /* Calculator */
    { 0x22, 0x34 }, /* Play / Pause */
    { 0x24, 0x3B }, /* Media Stop */
    { 0x2E, 0x21 }, /* Volume Down */
    { 0x30, 0x32 }, /* Volume Up */
    { 0x32, 0x3A }, /* WWW Home */
    { 0x65, 0x10 }, /* WWW Search */
    { 0x66, 0x18 }, /* WWW Favorites */
    { 0x67, 0x20 }, /* WWW Refresh */
    { 0x68, 0x28 }, /* WWW Stop */
    { 0x69, 0x30 }, /* WWW Forward */
    { 0x6A, 0x38 }, /* WWW Back */
    { 0x6B, 0x40 }, /* My Computer */
    { 0x6C, 0x48 }, /* Email */
    { 0x6D, 0x50 }  /* Media Select */
};

#define PS2_EXT_PAIR_COUNT ((DWORD)(sizeof(g_ext_pairs) / sizeof(g_ext_pairs[0])))

/*
 * Base (non-extended) Set 1 -> USB HID Usage Page 0x07 (indexed by Set 1 byte).
 */
static const BYTE g_set1_to_hid[128] = {
    /* 0x00 */ 0x00, 0x29, 0x1E, 0x1F, 0x20, 0x21, 0x22, 0x23,
    /* 0x08 */ 0x24, 0x25, 0x26, 0x27, 0x2D, 0x2E, 0x2A, 0x2B,
    /* 0x10 */ 0x14, 0x1A, 0x08, 0x15, 0x17, 0x1C, 0x18, 0x0C,
    /* 0x18 */ 0x12, 0x13, 0x2F, 0x30, 0x28, 0xE0, 0x04, 0x16,
    /* 0x20 */ 0x07, 0x09, 0x0A, 0x0B, 0x0D, 0x0E, 0x0F, 0x33,
    /* 0x28 */ 0x34, 0x35, 0xE1, 0x31, 0x1D, 0x1B, 0x06, 0x19,
    /* 0x30 */ 0x05, 0x11, 0x10, 0x36, 0x37, 0x38, 0xE5, 0x55,
    /* 0x38 */ 0xE2, 0x2C, 0x39, 0x3A, 0x3B, 0x3C, 0x3D, 0x3E,
    /* 0x40 */ 0x3F, 0x40, 0x41, 0x42, 0x43, 0x53, 0x47, 0x5F,
    /* 0x48 */ 0x60, 0x61, 0x56, 0x5C, 0x5D, 0x5E, 0x57, 0x59,
    /* 0x50 */ 0x5A, 0x5B, 0x62, 0x63, 0x46, 0x00, 0x64, 0x44,
    /* 0x58 */ 0x45, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    /* 0x60 */ 0x00, 0x00, 0x00, 0x00, 0x68, 0x69, 0x6A, 0x6B,
    /* 0x68 */ 0x6C, 0x6D, 0x6E, 0x6F, 0x70, 0x71, 0x72, 0x73,
    /* 0x70 */ 0x88, 0x00, 0x00, 0x87, 0x00, 0x00, 0x00, 0x00,
    /* 0x78 */ 0x00, 0x8A, 0x00, 0x8B, 0x00, 0x89, 0x00, 0x00
};

/*
 * Extended (0xE0) Set 1 -> USB HID Usage Page 0x07 pairs.
 */
typedef struct {
    BYTE set1;
    BYTE hid;
} PS2_HID_PAIR;

static const PS2_HID_PAIR g_ext_set1_hid[] = {
    { 0x47, 0x4A }, /* Home */
    { 0x48, 0x52 }, /* Up Arrow */
    { 0x49, 0x4B }, /* Page Up */
    { 0x4B, 0x50 }, /* Left Arrow */
    { 0x4D, 0x4F }, /* Right Arrow */
    { 0x4F, 0x4D }, /* End */
    { 0x50, 0x51 }, /* Down Arrow */
    { 0x51, 0x4E }, /* Page Down */
    { 0x52, 0x49 }, /* Insert */
    { 0x53, 0x4C }, /* Delete */
    { 0x1C, 0x58 }, /* KP Enter */
    { 0x35, 0x54 }, /* KP / */
    { 0x1D, 0xE4 }, /* Right Ctrl */
    { 0x38, 0xE6 }, /* Right Alt */
    { 0x5B, 0xE3 }, /* Left GUI */
    { 0x5C, 0xE7 }, /* Right GUI */
    { 0x5D, 0x65 }, /* Application / Menu */
    { 0x37, 0x46 }, /* Print Screen */
    { 0x46, 0x48 }, /* Ctrl+Break (Pause) */
    { 0x5E, 0x66 }  /* Power */
};

#define PS2_EXT_HID_COUNT ((DWORD)(sizeof(g_ext_set1_hid) / sizeof(g_ext_set1_hid[0])))

/*
 * Exact IBM PC/AT typematic repeat rate table (rates scaled by 10, i.e. Hz * 10).
 * Indexed by bits 0..4 of the 0xF3 parameter byte (0x00..0x1F).
 * Standard formula: rate = 1 / ((8 + (r & 7)) * 2^((r >> 3) & 3) * 0.00417).
 */
static const WORD g_typematic_rate_x10[32] = {
    300, 267, 240, 218, 200, 185, 171, 160,
    150, 133, 120, 109, 100,  92,  86,  80,
     75,  67,  60,  55,  50,  46,  43,  40,
     37,  33,  30,  27,  25,  23,  21,  20
};

/* Repeat period in microseconds corresponding to g_typematic_rate_x10[r]. */
static const DWORD g_typematic_period_us[32] = {
     33333u,  37500u,  41667u,  45833u,  50000u,  54167u,  58333u,  62500u,
     66667u,  75000u,  83333u,  91667u, 100000u, 108333u, 116667u, 125000u,
    133333u, 150000u, 166667u, 183333u, 200000u, 216667u, 233333u, 250000u,
    266667u, 300000u, 333333u, 366667u, 400000u, 433333u, 466667u, 500000u
};

/* ---- Decoder state ---- */

typedef struct {
    BYTE  mode;
    BYTE  state;
    BYTE  modifiers;
    BYTE  leds;
    BYTE  last_set1;
    BYTE  last_set2;
    BYTE  last_hid;
    BYTE  last_flags;
    DWORD events;
    DWORD errors;
} PS2_DECODER;

static PS2_DECODER g_decoder = {
    PS2_MODE_SET2, PS2_ST_IDLE, 0, 0, 0, 0, 0, 0, 0, 0
};

/* ---- Static buffer & version exports ---- */

WASM_EXPORT DWORD ps2_module_version(void) {
    return PS2_MODULE_VERSION;
}

WASM_EXPORT BYTE *ps2_get_scratch_ptr(void) {
    return g_ps2_scratch;
}

WASM_EXPORT DWORD ps2_get_scratch_size(void) {
    return PS2_SCRATCH_SIZE;
}

WASM_EXPORT BYTE *ps2_get_out_ptr(void) {
    return g_ps2_out;
}

WASM_EXPORT DWORD ps2_get_out_size(void) {
    return PS2_OUT_SIZE;
}

/* ---- Single-code lookup exports ---- */

WASM_EXPORT BYTE ps2_set1_to_set2(BYTE set1, BYTE extended) {
    BYTE base = (BYTE)(set1 & 0x7Fu);
    if (extended) {
        DWORD i;
        for (i = 0; i < PS2_EXT_PAIR_COUNT; i++) {
            if (g_ext_pairs[i].set1 == base) {
                return g_ext_pairs[i].set2;
            }
        }
        return 0;
    }
    return g_set1_to_set2[base];
}

WASM_EXPORT BYTE ps2_set2_to_set1(BYTE set2, BYTE extended) {
    if (extended) {
        DWORD i;
        for (i = 0; i < PS2_EXT_PAIR_COUNT; i++) {
            if (g_ext_pairs[i].set2 == set2) {
                return g_ext_pairs[i].set1;
            }
        }
        return 0;
    }
    return g_set2_to_set1[set2];
}

WASM_EXPORT BYTE ps2_set1_to_hid(BYTE set1, BYTE extended) {
    BYTE base = (BYTE)(set1 & 0x7Fu);
    if (extended) {
        DWORD i;
        for (i = 0; i < PS2_EXT_HID_COUNT; i++) {
            if (g_ext_set1_hid[i].set1 == base) {
                return g_ext_set1_hid[i].hid;
            }
        }
        return 0;
    }
    return g_set1_to_hid[base];
}

WASM_EXPORT BYTE ps2_set2_to_hid(BYTE set2, BYTE extended) {
    BYTE s1 = ps2_set2_to_set1(set2, extended);
    if (s1 == 0) {
        return 0;
    }
    return ps2_set1_to_hid(s1, extended);
}

/*
 * Returns packed DWORD:
 *   bits 0..7 : Set 1 make scancode
 *   bits 8..15: prefix (0 = none, 1 = 0xE0, 2 = 0xE1 Pause)
 *   returns 0 if unmapped.
 */
WASM_EXPORT DWORD ps2_hid_to_set1(BYTE hid) {
    DWORD i;
    if (hid == 0) {
        return 0;
    }
    if (hid == 0x48) { /* Pause/Break: E1 1D 45 */
        return ((DWORD)PS2_PREFIX_E1 << 8) | 0x45u;
    }
    for (i = 0; i < PS2_EXT_HID_COUNT; i++) {
        if (g_ext_set1_hid[i].hid == hid && g_ext_set1_hid[i].hid != 0x48) {
            return ((DWORD)PS2_PREFIX_E0 << 8) | (DWORD)g_ext_set1_hid[i].set1;
        }
    }
    for (i = 1; i < 128; i++) {
        if (g_set1_to_hid[i] == hid) {
            return (DWORD)i;
        }
    }
    return 0;
}

/*
 * Returns packed DWORD:
 *   bits 0..7 : Set 2 make scancode
 *   bits 8..15: prefix (0 = none, 1 = 0xE0, 2 = 0xE1 Pause)
 *   returns 0 if unmapped.
 */
WASM_EXPORT DWORD ps2_hid_to_set2(BYTE hid) {
    DWORD s1p = ps2_hid_to_set1(hid);
    BYTE prefix;
    BYTE s1;
    BYTE s2;
    if (s1p == 0) {
        return 0;
    }
    prefix = (BYTE)((s1p >> 8) & 0xFFu);
    s1 = (BYTE)(s1p & 0xFFu);
    if (prefix == PS2_PREFIX_E1) {
        return ((DWORD)PS2_PREFIX_E1 << 8) | 0x77u;
    }
    s2 = ps2_set1_to_set2(s1, (BYTE)(prefix == PS2_PREFIX_E0 ? 1 : 0));
    if (s2 == 0) {
        return 0;
    }
    return ((DWORD)prefix << 8) | (DWORD)s2;
}

WASM_EXPORT BYTE ps2_modifier_bit_for_hid(BYTE hid) {
    if (hid >= 0xE0u && hid <= 0xE7u) {
        return (BYTE)(1u << (hid - 0xE0u));
    }
    return 0;
}

WASM_EXPORT BYTE ps2_is_modifier_hid(BYTE hid) {
    return (BYTE)((hid >= 0xE0u && hid <= 0xE7u) ? 1u : 0u);
}

/* ---- Full multi-byte sequence encoders ---- */

WASM_EXPORT INT32 ps2_encode_hid_to_set1(BYTE hid, BYTE pressed, BYTE *out, DWORD out_cap) {
    DWORD s1p;
    BYTE prefix;
    BYTE code;
    if (out == NULL) {
        return PS2_ERR_NULL;
    }
    /* Pause/Break: make-only 6-byte sequence */
    if (hid == 0x48u) {
        if (!pressed) {
            return 0;
        }
        if (out_cap < 6u) {
            return PS2_ERR_SIZE;
        }
        out[0] = 0xE1u;
        out[1] = 0x1Du;
        out[2] = 0x45u;
        out[3] = 0xE1u;
        out[4] = 0x9Du;
        out[5] = 0xC5u;
        return 6;
    }
    /* PrintScreen: E0 2A E0 37 / E0 B7 E0 AA */
    if (hid == 0x46u) {
        if (out_cap < 4u) {
            return PS2_ERR_SIZE;
        }
        if (pressed) {
            out[0] = 0xE0u;
            out[1] = 0x2Au;
            out[2] = 0xE0u;
            out[3] = 0x37u;
        } else {
            out[0] = 0xE0u;
            out[1] = 0xB7u;
            out[2] = 0xE0u;
            out[3] = 0xAAu;
        }
        return 4;
    }
    s1p = ps2_hid_to_set1(hid);
    if (s1p == 0) {
        return PS2_ERR_BAD_PARAM;
    }
    prefix = (BYTE)((s1p >> 8) & 0xFFu);
    code = (BYTE)(s1p & 0x7Fu);
    if (!pressed) {
        code = (BYTE)(code | 0x80u);
    }
    if (prefix == PS2_PREFIX_E0) {
        if (out_cap < 2u) {
            return PS2_ERR_SIZE;
        }
        out[0] = 0xE0u;
        out[1] = code;
        return 2;
    }
    if (out_cap < 1u) {
        return PS2_ERR_SIZE;
    }
    out[0] = code;
    return 1;
}

WASM_EXPORT INT32 ps2_encode_hid_to_set2(BYTE hid, BYTE pressed, BYTE *out, DWORD out_cap) {
    DWORD s2p;
    BYTE prefix;
    BYTE code;
    if (out == NULL) {
        return PS2_ERR_NULL;
    }
    /* Pause/Break: make-only 8-byte sequence */
    if (hid == 0x48u) {
        if (!pressed) {
            return 0;
        }
        if (out_cap < 8u) {
            return PS2_ERR_SIZE;
        }
        out[0] = 0xE1u;
        out[1] = 0x14u;
        out[2] = 0x77u;
        out[3] = 0xE1u;
        out[4] = 0xF0u;
        out[5] = 0x14u;
        out[6] = 0xF0u;
        out[7] = 0x77u;
        return 8;
    }
    /* PrintScreen: E0 12 E0 7C / E0 F0 7C E0 F0 12 */
    if (hid == 0x46u) {
        if (pressed) {
            if (out_cap < 4u) {
                return PS2_ERR_SIZE;
            }
            out[0] = 0xE0u;
            out[1] = 0x12u;
            out[2] = 0xE0u;
            out[3] = 0x7Cu;
            return 4;
        } else {
            if (out_cap < 6u) {
                return PS2_ERR_SIZE;
            }
            out[0] = 0xE0u;
            out[1] = 0xF0u;
            out[2] = 0x7Cu;
            out[3] = 0xE0u;
            out[4] = 0xF0u;
            out[5] = 0x12u;
            return 6;
        }
    }
    s2p = ps2_hid_to_set2(hid);
    if (s2p == 0) {
        return PS2_ERR_BAD_PARAM;
    }
    prefix = (BYTE)((s2p >> 8) & 0xFFu);
    code = (BYTE)(s2p & 0xFFu);
    if (prefix == PS2_PREFIX_E0) {
        if (pressed) {
            if (out_cap < 2u) {
                return PS2_ERR_SIZE;
            }
            out[0] = 0xE0u;
            out[1] = code;
            return 2;
        } else {
            if (out_cap < 3u) {
                return PS2_ERR_SIZE;
            }
            out[0] = 0xE0u;
            out[1] = 0xF0u;
            out[2] = code;
            return 3;
        }
    }
    if (pressed) {
        if (out_cap < 1u) {
            return PS2_ERR_SIZE;
        }
        out[0] = code;
        return 1;
    }
    if (out_cap < 2u) {
        return PS2_ERR_SIZE;
    }
    out[0] = 0xF0u;
    out[1] = code;
    return 2;
}

/* ---- Streaming decoder state machine ---- */

INTERNAL void ps2_commit_event(PS2_DECODER *d, BYTE set1, BYTE set2, BYTE hid, BYTE flags) {
    BYTE mod_bit = ps2_modifier_bit_for_hid(hid);
    BYTE release = (BYTE)(flags & PS2_EV_RELEASE);

    d->last_set1 = set1;
    d->last_set2 = set2;
    d->last_hid = hid;
    d->last_flags = flags;
    d->events++;

    if (mod_bit != 0) {
        if (release) {
            d->modifiers = (BYTE)(d->modifiers & (BYTE)(~mod_bit));
        } else {
            d->modifiers = (BYTE)(d->modifiers | mod_bit);
        }
    }
    if (!release) {
        if (hid == 0x39u) { /* Caps Lock */
            d->leds = (BYTE)(d->leds ^ PS2_LED_CAPS);
        } else if (hid == 0x53u) { /* Num Lock */
            d->leds = (BYTE)(d->leds ^ PS2_LED_NUM);
        } else if (hid == 0x47u) { /* Scroll Lock */
            d->leds = (BYTE)(d->leds ^ PS2_LED_SCROLL);
        }
    }
}

INTERNAL INT32 ps2_feed_set1(PS2_DECODER *d, BYTE b) {
    switch (d->state) {
    case PS2_ST_IDLE:
        if (b == 0xE0u) {
            d->state = PS2_ST_E0;
            return 0;
        }
        if (b == 0xE1u) {
            d->state = PS2_ST_E1_1;
            return 0;
        }
        {
            BYTE release = (BYTE)((b & 0x80u) ? PS2_EV_RELEASE : 0u);
            BYTE base = (BYTE)(b & 0x7Fu);
            BYTE set2 = ps2_set1_to_set2(base, 0);
            BYTE hid = ps2_set1_to_hid(base, 0);
            ps2_commit_event(d, base, set2, hid, release);
            return 1;
        }

    case PS2_ST_E0:
        d->state = PS2_ST_IDLE;
        {
            BYTE release = (BYTE)((b & 0x80u) ? PS2_EV_RELEASE : 0u);
            BYTE base = (BYTE)(b & 0x7Fu);
            /* Fake shift framing bytes used by PrintScreen and NumLock+nav */
            if (base == 0x2Au || base == 0x36u) {
                d->last_flags = (BYTE)(PS2_EV_EXTENDED | PS2_EV_FAKE_SHIFT | release);
                return 0;
            }
            {
                BYTE set2 = ps2_set1_to_set2(base, 1);
                BYTE hid = ps2_set1_to_hid(base, 1);
                BYTE flags = (BYTE)(PS2_EV_EXTENDED | release);
                if (base == 0x37u) {
                    flags = (BYTE)(flags | PS2_EV_PRTSCN);
                }
                ps2_commit_event(d, base, set2, hid, flags);
                return 1;
            }
        }

    /* Pause/Break Set 1: E1 1D 45 E1 9D C5 */
    case PS2_ST_E1_1:
        if (b == 0x1Du) { d->state = PS2_ST_E1_2; return 0; }
        d->state = PS2_ST_IDLE; d->errors++; return PS2_ERR_BAD_SEQ;
    case PS2_ST_E1_2:
        if (b == 0x45u) { d->state = PS2_ST_E1_3; return 0; }
        d->state = PS2_ST_IDLE; d->errors++; return PS2_ERR_BAD_SEQ;
    case PS2_ST_E1_3:
        if (b == 0xE1u) { d->state = PS2_ST_E1_4; return 0; }
        d->state = PS2_ST_IDLE; d->errors++; return PS2_ERR_BAD_SEQ;
    case PS2_ST_E1_4:
        if (b == 0x9Du) { d->state = PS2_ST_E1_5; return 0; }
        d->state = PS2_ST_IDLE; d->errors++; return PS2_ERR_BAD_SEQ;
    case PS2_ST_E1_5:
        d->state = PS2_ST_IDLE;
        if (b == 0xC5u) {
            ps2_commit_event(d, 0x45u, 0x77u, 0x48u, PS2_EV_PAUSE);
            return 1;
        }
        d->errors++;
        return PS2_ERR_BAD_SEQ;

    default:
        d->state = PS2_ST_IDLE;
        d->errors++;
        return PS2_ERR_BAD_SEQ;
    }
}

INTERNAL INT32 ps2_feed_set2(PS2_DECODER *d, BYTE b) {
    switch (d->state) {
    case PS2_ST_IDLE:
        if (b == 0xE0u) {
            d->state = PS2_ST_E0;
            return 0;
        }
        if (b == 0xF0u) {
            d->state = PS2_ST_F0;
            return 0;
        }
        if (b == 0xE1u) {
            d->state = PS2_ST_E1_1;
            return 0;
        }
        {
            BYTE set1 = ps2_set2_to_set1(b, 0);
            BYTE hid = ps2_set1_to_hid(set1, 0);
            ps2_commit_event(d, set1, b, hid, 0);
            return 1;
        }

    case PS2_ST_F0:
        d->state = PS2_ST_IDLE;
        {
            BYTE set1 = ps2_set2_to_set1(b, 0);
            BYTE hid = ps2_set1_to_hid(set1, 0);
            ps2_commit_event(d, set1, b, hid, PS2_EV_RELEASE);
            return 1;
        }

    case PS2_ST_E0:
        if (b == 0xF0u) {
            d->state = PS2_ST_E0_F0;
            return 0;
        }
        d->state = PS2_ST_IDLE;
        if (b == 0x12u || b == 0x59u) {
            d->last_flags = (BYTE)(PS2_EV_EXTENDED | PS2_EV_FAKE_SHIFT);
            return 0;
        }
        {
            BYTE set1 = ps2_set2_to_set1(b, 1);
            BYTE hid = ps2_set1_to_hid(set1, 1);
            BYTE flags = PS2_EV_EXTENDED;
            if (b == 0x7Cu) {
                flags = (BYTE)(flags | PS2_EV_PRTSCN);
            }
            ps2_commit_event(d, set1, b, hid, flags);
            return 1;
        }

    case PS2_ST_E0_F0:
        d->state = PS2_ST_IDLE;
        if (b == 0x12u || b == 0x59u) {
            d->last_flags = (BYTE)(PS2_EV_EXTENDED | PS2_EV_FAKE_SHIFT | PS2_EV_RELEASE);
            return 0;
        }
        {
            BYTE set1 = ps2_set2_to_set1(b, 1);
            BYTE hid = ps2_set1_to_hid(set1, 1);
            BYTE flags = (BYTE)(PS2_EV_EXTENDED | PS2_EV_RELEASE);
            if (b == 0x7Cu) {
                flags = (BYTE)(flags | PS2_EV_PRTSCN);
            }
            ps2_commit_event(d, set1, b, hid, flags);
            return 1;
        }

    /* Pause/Break Set 2: E1 14 77 E1 F0 14 F0 77 */
    case PS2_ST_E1_1:
        if (b == 0x14u) { d->state = PS2_ST_E1_2; return 0; }
        d->state = PS2_ST_IDLE; d->errors++; return PS2_ERR_BAD_SEQ;
    case PS2_ST_E1_2:
        if (b == 0x77u) { d->state = PS2_ST_E1_3; return 0; }
        d->state = PS2_ST_IDLE; d->errors++; return PS2_ERR_BAD_SEQ;
    case PS2_ST_E1_3:
        if (b == 0xE1u) { d->state = PS2_ST_E1_4; return 0; }
        d->state = PS2_ST_IDLE; d->errors++; return PS2_ERR_BAD_SEQ;
    case PS2_ST_E1_4:
        if (b == 0xF0u) { d->state = PS2_ST_E1_5; return 0; }
        d->state = PS2_ST_IDLE; d->errors++; return PS2_ERR_BAD_SEQ;
    case PS2_ST_E1_5:
        if (b == 0x14u) { d->state = PS2_ST_E1_6; return 0; }
        d->state = PS2_ST_IDLE; d->errors++; return PS2_ERR_BAD_SEQ;
    case PS2_ST_E1_6:
        if (b == 0xF0u) { d->state = PS2_ST_E1_7; return 0; }
        d->state = PS2_ST_IDLE; d->errors++; return PS2_ERR_BAD_SEQ;
    case PS2_ST_E1_7:
        d->state = PS2_ST_IDLE;
        if (b == 0x77u) {
            ps2_commit_event(d, 0x45u, 0x77u, 0x48u, PS2_EV_PAUSE);
            return 1;
        }
        d->errors++;
        return PS2_ERR_BAD_SEQ;

    default:
        d->state = PS2_ST_IDLE;
        d->errors++;
        return PS2_ERR_BAD_SEQ;
    }
}

WASM_EXPORT INT32 ps2_decoder_reset(BYTE mode) {
    if (mode != PS2_MODE_SET1 && mode != PS2_MODE_SET2) {
        return PS2_ERR_BAD_PARAM;
    }
    ps2_zero((BYTE *)&g_decoder, (DWORD)sizeof(g_decoder));
    g_decoder.mode = mode;
    return PS2_OK;
}

WASM_EXPORT INT32 ps2_decoder_feed_byte(BYTE b) {
    if (g_decoder.mode == PS2_MODE_SET1) {
        return ps2_feed_set1(&g_decoder, b);
    }
    return ps2_feed_set2(&g_decoder, b);
}

WASM_EXPORT DWORD ps2_decoder_get_last_event(void) {
    return ((DWORD)g_decoder.last_set1)
         | ((DWORD)g_decoder.last_hid << 8)
         | ((DWORD)g_decoder.last_flags << 16)
         | ((DWORD)g_decoder.modifiers << 24);
}

WASM_EXPORT DWORD ps2_decoder_get_last_set2(void) {
    DWORD ext = (g_decoder.last_flags & PS2_EV_EXTENDED) ? 1u : 0u;
    return (ext << 8) | (DWORD)g_decoder.last_set2;
}

WASM_EXPORT INT32 ps2_decoder_feed_buffer(const BYTE *in, DWORD len, DWORD *out_events, DWORD max_events) {
    DWORD i;
    DWORD count = 0;
    if (in == NULL) {
        return PS2_ERR_NULL;
    }
    for (i = 0; i < len; i++) {
        INT32 r = ps2_decoder_feed_byte(in[i]);
        if (r == 1) {
            if (out_events != NULL && count < max_events) {
                out_events[count] = ps2_decoder_get_last_event();
            }
            count++;
        }
    }
    return (INT32)count;
}

WASM_EXPORT BYTE ps2_decoder_get_modifiers(void) {
    return g_decoder.modifiers;
}

WASM_EXPORT BYTE ps2_decoder_get_leds(void) {
    return g_decoder.leds;
}

WASM_EXPORT void ps2_decoder_set_leds(BYTE leds) {
    g_decoder.leds = (BYTE)(leds & 0x07u);
}

WASM_EXPORT BYTE ps2_decoder_get_state(void) {
    return g_decoder.state;
}

WASM_EXPORT BYTE ps2_decoder_get_mode(void) {
    return g_decoder.mode;
}

WASM_EXPORT DWORD ps2_decoder_get_event_count(void) {
    return g_decoder.events;
}

WASM_EXPORT DWORD ps2_decoder_get_error_count(void) {
    return g_decoder.errors;
}

/* ---- Byte-stream translators (Set 2 <-> Set 1) ---- */

WASM_EXPORT INT32 ps2_translate_set2_stream(const BYTE *in, DWORD len, BYTE *out, DWORD out_cap) {
    PS2_DECODER d;
    DWORD i;
    DWORD wp = 0;
    if (in == NULL || out == NULL) {
        return PS2_ERR_NULL;
    }
    ps2_zero((BYTE *)&d, (DWORD)sizeof(d));
    d.mode = PS2_MODE_SET2;

    for (i = 0; i < len; i++) {
        INT32 r = ps2_feed_set2(&d, in[i]);
        if (r == 0 && (d.last_flags & PS2_EV_FAKE_SHIFT)) {
            BYTE release = (BYTE)(d.last_flags & PS2_EV_RELEASE);
            BYTE fs = (in[i] == 0x12u) ? 0x2Au : 0x36u;
            d.last_flags = 0;
            if (wp + 2u > out_cap) {
                return PS2_ERR_SIZE;
            }
            out[wp++] = 0xE0u;
            out[wp++] = (BYTE)(fs | (release ? 0x80u : 0x00u));
        } else if (r == 1) {
            if (d.last_flags & PS2_EV_PAUSE) {
                if (wp + 6u > out_cap) {
                    return PS2_ERR_SIZE;
                }
                out[wp++] = 0xE1u;
                out[wp++] = 0x1Du;
                out[wp++] = 0x45u;
                out[wp++] = 0xE1u;
                out[wp++] = 0x9Du;
                out[wp++] = 0xC5u;
            } else if (d.last_set1 != 0) {
                BYTE code = (BYTE)(d.last_set1 | ((d.last_flags & PS2_EV_RELEASE) ? 0x80u : 0x00u));
                if (d.last_flags & PS2_EV_EXTENDED) {
                    if (wp + 2u > out_cap) {
                        return PS2_ERR_SIZE;
                    }
                    out[wp++] = 0xE0u;
                    out[wp++] = code;
                } else {
                    if (wp + 1u > out_cap) {
                        return PS2_ERR_SIZE;
                    }
                    out[wp++] = code;
                }
            }
        }
    }
    return (INT32)wp;
}

WASM_EXPORT INT32 ps2_translate_set1_stream(const BYTE *in, DWORD len, BYTE *out, DWORD out_cap) {
    PS2_DECODER d;
    DWORD i;
    DWORD wp = 0;
    if (in == NULL || out == NULL) {
        return PS2_ERR_NULL;
    }
    ps2_zero((BYTE *)&d, (DWORD)sizeof(d));
    d.mode = PS2_MODE_SET1;

    for (i = 0; i < len; i++) {
        INT32 r = ps2_feed_set1(&d, in[i]);
        if (r == 0 && (d.last_flags & PS2_EV_FAKE_SHIFT)) {
            BYTE release = (BYTE)(d.last_flags & PS2_EV_RELEASE);
            BYTE fs = ((in[i] & 0x7Fu) == 0x2Au) ? 0x12u : 0x59u;
            d.last_flags = 0;
            if (release) {
                if (wp + 3u > out_cap) {
                    return PS2_ERR_SIZE;
                }
                out[wp++] = 0xE0u;
                out[wp++] = 0xF0u;
                out[wp++] = fs;
            } else {
                if (wp + 2u > out_cap) {
                    return PS2_ERR_SIZE;
                }
                out[wp++] = 0xE0u;
                out[wp++] = fs;
            }
        } else if (r == 1) {
            if (d.last_flags & PS2_EV_PAUSE) {
                if (wp + 8u > out_cap) {
                    return PS2_ERR_SIZE;
                }
                out[wp++] = 0xE1u;
                out[wp++] = 0x14u;
                out[wp++] = 0x77u;
                out[wp++] = 0xE1u;
                out[wp++] = 0xF0u;
                out[wp++] = 0x14u;
                out[wp++] = 0xF0u;
                out[wp++] = 0x77u;
            } else if (d.last_set2 != 0) {
                BYTE ext = (BYTE)(d.last_flags & PS2_EV_EXTENDED);
                BYTE rel = (BYTE)(d.last_flags & PS2_EV_RELEASE);
                DWORD need = (ext ? 1u : 0u) + (rel ? 1u : 0u) + 1u;
                if (wp + need > out_cap) {
                    return PS2_ERR_SIZE;
                }
                if (ext) {
                    out[wp++] = 0xE0u;
                }
                if (rel) {
                    out[wp++] = 0xF0u;
                }
                out[wp++] = d.last_set2;
            }
        }
    }
    return (INT32)wp;
}

/* ---- PS/2 Typematic Rate & Delay (Command 0xF3) ---- */

WASM_EXPORT BYTE ps2_typematic_default(void) {
    return PS2_TYPEMATIC_DEFAULT;
}

WASM_EXPORT BYTE ps2_typematic_is_valid(BYTE val) {
    return (BYTE)((val & 0x80u) == 0u ? 1u : 0u);
}

WASM_EXPORT DWORD ps2_typematic_decode_delay_ms(BYTE val) {
    DWORD idx = (DWORD)((val >> 5) & 0x03u);
    return (idx + 1u) * 250u;
}

WASM_EXPORT DWORD ps2_typematic_decode_rate_hz_x10(BYTE val) {
    return (DWORD)g_typematic_rate_x10[val & 0x1Fu];
}

WASM_EXPORT DWORD ps2_typematic_decode_period_us(BYTE val) {
    return g_typematic_period_us[val & 0x1Fu];
}

WASM_EXPORT BYTE ps2_typematic_encode(DWORD delay_ms, DWORD rate_hz_x10) {
    DWORD delay_bits;
    DWORD best_idx = 0;
    DWORD best_diff = 0xFFFFFFFFu;
    DWORD i;

    if (delay_ms <= 375u) {
        delay_bits = 0u; /* 250 ms */
    } else if (delay_ms <= 625u) {
        delay_bits = 1u; /* 500 ms */
    } else if (delay_ms <= 875u) {
        delay_bits = 2u; /* 750 ms */
    } else {
        delay_bits = 3u; /* 1000 ms */
    }

    for (i = 0; i < 32u; i++) {
        DWORD r = (DWORD)g_typematic_rate_x10[i];
        DWORD diff = (r > rate_hz_x10) ? (r - rate_hz_x10) : (rate_hz_x10 - r);
        if (diff < best_diff) {
            best_diff = diff;
            best_idx = i;
        }
    }
    return (BYTE)((delay_bits << 5) | (best_idx & 0x1Fu));
}
