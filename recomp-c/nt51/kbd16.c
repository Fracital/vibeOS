/*
 * NT 5.1 (Windows XP SP1) WOW16 KEYBOARD.DRV (base/mvdm/wow16/drivers/keyboard)
 * scan-code <-> VK mapping, MapVirtualKey, VkKeyScan, ToAscii, OemKeyScan,
 * GetKeyboardType, GetKeyNameText, modifier state, and Ansi/Oem helpers
 * ported to freestanding C->WASM.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/mvdm/wow16/drivers/keyboard/keyboard.def & kbd.def:
 *       Ordinal exports: Inquire @1, Enable @2, Disable @3, ToAscii @4,
 *       AnsiToOem @5, OemToAnsi @6, SetSpeed @7, ScreenSwitchEnable @100,
 *       GetTableSeg @126, NewTable @127, OemKeyScan @128, VkKeyScan @129,
 *       GetKeyboardType @130, MapVirtualKey @131, GetKBCodePage @132,
 *       GetKeyNameText @133, AnsiToOemBuff @134, OemToAnsiBuff @135,
 *       EnableKBSysReq @136, GetBIOSKeyProc @137.
 *   - base/mvdm/wow16/drivers/keyboard/kbdlocal.asm:
 *       inquireData (KBINFO: BeginRange1=255, EndRange1=254, BeginRange2=255,
 *       EndRange2=254, stateSize=4, numFunc=10/12), fSysReq flags in
 *       EnableKBSysReq (0x01/0x02 int2, 0x04/0x08 CVWBreak).
 *   - base/mvdm/wow32/wkbman.c & wkbdtbl2.h:
 *       WKB32ToAscii, WKB32OemKeyScan, WKB32VkKeyScan, WKB32GetKeyboardType,
 *       WKB32MapVirtualKey (dead-key high bit 0x80000000 mirrored to 0x8000),
 *       WKB32GetKBCodePage, WKB32GetKeyNameText, WKB32AnsiToOemBuff,
 *       WKB32OemToAnsiBuff.
 *   - windows/core/ntuser/kbd/txt/kbdus.txt:
 *       US 101/102-key scan code layout, shifted/ctrl character table,
 *       KEYNAME and KEYNAME_EXT string tables.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Win16/Win32 Virtual-Key constants (winuser.h) --- */

#define VK_BACK         0x08u
#define VK_TAB          0x09u
#define VK_CLEAR        0x0Cu
#define VK_RETURN       0x0Du
#define VK_SHIFT        0x10u
#define VK_CONTROL      0x11u
#define VK_MENU         0x12u
#define VK_PAUSE        0x13u
#define VK_CAPITAL      0x14u
#define VK_ESCAPE       0x1Bu
#define VK_SPACE        0x20u
#define VK_PRIOR        0x21u
#define VK_NEXT         0x22u
#define VK_END          0x23u
#define VK_HOME         0x24u
#define VK_LEFT         0x25u
#define VK_UP           0x26u
#define VK_RIGHT        0x27u
#define VK_DOWN         0x28u
#define VK_SNAPSHOT     0x2Cu
#define VK_INSERT       0x2Du
#define VK_DELETE       0x2Eu
#define VK_HELP         0x2Fu

#define VK_LWIN         0x5Bu
#define VK_RWIN         0x5Cu
#define VK_APPS         0x5Du

#define VK_NUMPAD0      0x60u
#define VK_NUMPAD1      0x61u
#define VK_NUMPAD2      0x62u
#define VK_NUMPAD3      0x63u
#define VK_NUMPAD4      0x64u
#define VK_NUMPAD5      0x65u
#define VK_NUMPAD6      0x66u
#define VK_NUMPAD7      0x67u
#define VK_NUMPAD8      0x68u
#define VK_NUMPAD9      0x69u
#define VK_MULTIPLY     0x6Au
#define VK_ADD          0x6Bu
#define VK_SUBTRACT     0x6Du
#define VK_DECIMAL      0x6Eu
#define VK_DIVIDE       0x6Fu

#define VK_F1           0x70u
#define VK_F2           0x71u
#define VK_F3           0x72u
#define VK_F4           0x73u
#define VK_F5           0x74u
#define VK_F6           0x75u
#define VK_F7           0x76u
#define VK_F8           0x77u
#define VK_F9           0x78u
#define VK_F10          0x79u
#define VK_F11          0x7Au
#define VK_F12          0x7Bu

#define VK_NUMLOCK      0x90u
#define VK_SCROLL       0x91u

#define VK_LSHIFT       0xA0u
#define VK_RSHIFT       0xA1u
#define VK_LCONTROL     0xA2u
#define VK_RCONTROL     0xA3u
#define VK_LMENU        0xA4u
#define VK_RMENU        0xA5u

#define VK_OEM_1        0xBAu  /* ;: */
#define VK_OEM_PLUS     0xBBu  /* =+ */
#define VK_OEM_COMMA    0xBCu  /* ,< */
#define VK_OEM_MINUS    0xBDu  /* -_ */
#define VK_OEM_PERIOD   0xBEu  /* .> */
#define VK_OEM_2        0xBFu  /* /? */
#define VK_OEM_3        0xC0u  /* `~ */
#define VK_OEM_4        0xDBu  /* [{ */
#define VK_OEM_5        0xDCu  /* \| */
#define VK_OEM_6        0xDDu  /* ]} */
#define VK_OEM_7        0xDEu  /* '" */
#define VK_OEM_102      0xE2u  /* \| (102-key ISO extra key) */

#define VK_CANCEL       0x03u

/* --- MapVirtualKey map types --- */

#define MAPVK_VK_TO_VSC     0u
#define MAPVK_VSC_TO_VK     1u
#define MAPVK_VK_TO_CHAR    2u
#define MAPVK_VSC_TO_VK_EX  3u

/* --- Modifier / toggle bitmasks --- */

#define KBD_MOD_LSHIFT      0x0001u
#define KBD_MOD_RSHIFT      0x0002u
#define KBD_MOD_LCTRL       0x0004u
#define KBD_MOD_RCTRL       0x0008u
#define KBD_MOD_LALT        0x0010u
#define KBD_MOD_RALT        0x0020u
#define KBD_MOD_CAPSLOCK    0x0040u
#define KBD_MOD_NUMLOCK     0x0080u
#define KBD_MOD_SCROLLLOCK  0x0100u

#define KBD_MOD_SHIFT_ANY   (KBD_MOD_LSHIFT | KBD_MOD_RSHIFT)
#define KBD_MOD_CTRL_ANY    (KBD_MOD_LCTRL  | KBD_MOD_RCTRL)
#define KBD_MOD_ALT_ANY     (KBD_MOD_LALT   | KBD_MOD_RALT)

/* --- Driver state (static to keep wasm32 stack small) --- */

/* Enhanced 101/102-key keyboard defaults matching kbdlocal.asm comment:
 *   TYPE = 4, SUBTYPE = 0, NUMFUNC = 12 (KBINFO reports 10 for XT/AT compat
 *   or 12 for enhanced). */
static uint32_t g_kbd_type = 4u;
static uint32_t g_kbd_subtype = 0u;
static uint32_t g_kbd_num_func = 12u;
static uint32_t g_kbd_code_page = 437u;
static uint8_t  g_sys_req = 0u;       /* fSysReq from kbdlocal.asm */
static uint32_t g_mod_mask = 0u;
static uint8_t  g_key_down[256];
static uint8_t  g_scratch_buf[64];

/* --- Set 1 Scan Code (0x00..0x58) -> VK_EX table (US 101/102-key) --- */
/* Derived from windows/core/ntuser/kbd/txt/kbdus.txt */

static const uint8_t g_sc_to_vk_ex[0x59] = {
    /* 0x00 */ 0,
    /* 0x01 */ VK_ESCAPE,
    /* 0x02 */ '1',
    /* 0x03 */ '2',
    /* 0x04 */ '3',
    /* 0x05 */ '4',
    /* 0x06 */ '5',
    /* 0x07 */ '6',
    /* 0x08 */ '7',
    /* 0x09 */ '8',
    /* 0x0A */ '9',
    /* 0x0B */ '0',
    /* 0x0C */ VK_OEM_MINUS,
    /* 0x0D */ VK_OEM_PLUS,
    /* 0x0E */ VK_BACK,
    /* 0x0F */ VK_TAB,
    /* 0x10 */ 'Q',
    /* 0x11 */ 'W',
    /* 0x12 */ 'E',
    /* 0x13 */ 'R',
    /* 0x14 */ 'T',
    /* 0x15 */ 'Y',
    /* 0x16 */ 'U',
    /* 0x17 */ 'I',
    /* 0x18 */ 'O',
    /* 0x19 */ 'P',
    /* 0x1A */ VK_OEM_4,
    /* 0x1B */ VK_OEM_6,
    /* 0x1C */ VK_RETURN,
    /* 0x1D */ VK_LCONTROL,
    /* 0x1E */ 'A',
    /* 0x1F */ 'S',
    /* 0x20 */ 'D',
    /* 0x21 */ 'F',
    /* 0x22 */ 'G',
    /* 0x23 */ 'H',
    /* 0x24 */ 'J',
    /* 0x25 */ 'K',
    /* 0x26 */ 'L',
    /* 0x27 */ VK_OEM_1,
    /* 0x28 */ VK_OEM_7,
    /* 0x29 */ VK_OEM_3,
    /* 0x2A */ VK_LSHIFT,
    /* 0x2B */ VK_OEM_5,
    /* 0x2C */ 'Z',
    /* 0x2D */ 'X',
    /* 0x2E */ 'C',
    /* 0x2F */ 'V',
    /* 0x30 */ 'B',
    /* 0x31 */ 'N',
    /* 0x32 */ 'M',
    /* 0x33 */ VK_OEM_COMMA,
    /* 0x34 */ VK_OEM_PERIOD,
    /* 0x35 */ VK_OEM_2,
    /* 0x36 */ VK_RSHIFT,
    /* 0x37 */ VK_MULTIPLY,
    /* 0x38 */ VK_LMENU,
    /* 0x39 */ VK_SPACE,
    /* 0x3A */ VK_CAPITAL,
    /* 0x3B */ VK_F1,
    /* 0x3C */ VK_F2,
    /* 0x3D */ VK_F3,
    /* 0x3E */ VK_F4,
    /* 0x3F */ VK_F5,
    /* 0x40 */ VK_F6,
    /* 0x41 */ VK_F7,
    /* 0x42 */ VK_F8,
    /* 0x43 */ VK_F9,
    /* 0x44 */ VK_F10,
    /* 0x45 */ VK_PAUSE,
    /* 0x46 */ VK_SCROLL,
    /* 0x47 */ VK_NUMPAD7,
    /* 0x48 */ VK_NUMPAD8,
    /* 0x49 */ VK_NUMPAD9,
    /* 0x4A */ VK_SUBTRACT,
    /* 0x4B */ VK_NUMPAD4,
    /* 0x4C */ VK_NUMPAD5,
    /* 0x4D */ VK_NUMPAD6,
    /* 0x4E */ VK_ADD,
    /* 0x4F */ VK_NUMPAD1,
    /* 0x50 */ VK_NUMPAD2,
    /* 0x51 */ VK_NUMPAD3,
    /* 0x52 */ VK_NUMPAD0,
    /* 0x53 */ VK_DECIMAL,
    /* 0x54 */ VK_SNAPSHOT,  /* Sys Req */
    /* 0x55 */ 0,
    /* 0x56 */ VK_OEM_102,
    /* 0x57 */ VK_F11,
    /* 0x58 */ VK_F12
};

/* --- E0-prefixed extended scan code -> VK lookup --- */

static uint8_t sc_ext_to_vk(uint32_t sc) {
    switch (sc) {
        case 0x1Cu: return VK_RETURN;
        case 0x1Du: return VK_RCONTROL;
        case 0x35u: return VK_DIVIDE;
        case 0x37u: return VK_SNAPSHOT;
        case 0x38u: return VK_RMENU;
        case 0x45u: return VK_NUMLOCK;
        case 0x46u: return VK_CANCEL;
        case 0x47u: return VK_HOME;
        case 0x48u: return VK_UP;
        case 0x49u: return VK_PRIOR;
        case 0x4Bu: return VK_LEFT;
        case 0x4Du: return VK_RIGHT;
        case 0x4Fu: return VK_END;
        case 0x50u: return VK_DOWN;
        case 0x51u: return VK_NEXT;
        case 0x52u: return VK_INSERT;
        case 0x53u: return VK_DELETE;
        case 0x56u: return VK_HELP;
        case 0x5Bu: return VK_LWIN;
        case 0x5Cu: return VK_RWIN;
        case 0x5Du: return VK_APPS;
        default:    return 0u;
    }
}

/* Collapse left/right modifier VKs for MapVirtualKey type 1 */
static uint8_t vk_collapse_lr(uint8_t vk) {
    switch (vk) {
        case VK_LSHIFT:
        case VK_RSHIFT:   return VK_SHIFT;
        case VK_LCONTROL:
        case VK_RCONTROL: return VK_CONTROL;
        case VK_LMENU:
        case VK_RMENU:    return VK_MENU;
        default:          return vk;
    }
}

/* --- VK -> unshifted/shifted/ctrl ASCII table (US layout, kbdus.txt) --- */

typedef struct {
    uint8_t vk;
    uint8_t normal;
    uint8_t shifted;
    uint8_t ctrl;     /* 0xFF means no ctrl char */
    uint8_t is_alpha; /* 1 if CapsLock inverts Shift */
} VkCharEntry;

static const VkCharEntry g_vk_char_table[] = {
    { VK_BACK,       0x08u, 0x08u, 0x7Fu, 0u },
    { VK_TAB,        0x09u, 0x09u, 0xFFu, 0u },
    { VK_RETURN,     0x0Du, 0x0Du, 0x0Au, 0u },
    { VK_ESCAPE,     0x1Bu, 0x1Bu, 0x1Bu, 0u },
    { VK_SPACE,      ' ',   ' ',   ' ',   0u },

    { '0',           '0',   ')',   0xFFu, 0u },
    { '1',           '1',   '!',   0xFFu, 0u },
    { '2',           '2',   '@',   0x00u, 0u }, /* Ctrl+Shift+2 -> NUL in kbdus.txt */
    { '3',           '3',   '#',   0xFFu, 0u },
    { '4',           '4',   '$',   0xFFu, 0u },
    { '5',           '5',   '%',   0xFFu, 0u },
    { '6',           '6',   '^',   0x1Eu, 0u }, /* Ctrl+Shift+6 -> RS in kbdus.txt */
    { '7',           '7',   '&',   0xFFu, 0u },
    { '8',           '8',   '*',   0xFFu, 0u },
    { '9',           '9',   '(',   0xFFu, 0u },

    { VK_OEM_3,      '`',   '~',   0xFFu, 0u },
    { VK_OEM_MINUS,  '-',   '_',   0x1Fu, 0u },
    { VK_OEM_PLUS,   '=',   '+',   0xFFu, 0u },
    { VK_OEM_4,      '[',   '{',   0x1Bu, 0u },
    { VK_OEM_6,      ']',   '}',   0x1Du, 0u },
    { VK_OEM_5,      '\\',  '|',   0x1Cu, 0u },
    { VK_OEM_1,      ';',   ':',   0xFFu, 0u },
    { VK_OEM_7,      '\'',  '"',   0xFFu, 0u },
    { VK_OEM_COMMA,  ',',   '<',   0xFFu, 0u },
    { VK_OEM_PERIOD, '.',   '>',   0xFFu, 0u },
    { VK_OEM_2,      '/',   '?',   0xFFu, 0u },
    { VK_OEM_102,    '\\',  '|',   0x1Cu, 0u },

    { VK_MULTIPLY,   '*',   '*',   0xFFu, 0u },
    { VK_ADD,        '+',   '+',   0xFFu, 0u },
    { VK_SUBTRACT,   '-',   '-',   0xFFu, 0u },
    { VK_DECIMAL,    '.',   '.',   0xFFu, 0u },
    { VK_DIVIDE,     '/',   '/',   0xFFu, 0u }
};

#define VK_CHAR_TABLE_LEN (sizeof(g_vk_char_table) / sizeof(g_vk_char_table[0]))

/* --- CP1252 (ANSI) <-> CP437 (OEM) translation for common extended bytes --- */

typedef struct {
    uint8_t ansi;
    uint8_t oem;
} CodePagePair;

static const CodePagePair g_ansi_oem_pairs[] = {
    { 0xA1u, 0xADu }, /* inverted ! */
    { 0xA2u, 0x9Bu }, /* cent */
    { 0xA3u, 0x9Cu }, /* pound */
    { 0xA5u, 0x9Du }, /* yen */
    { 0xA7u, 0x15u }, /* section */
    { 0xAAu, 0xA6u }, /* feminine ordinal */
    { 0xABu, 0xAEu }, /* << */
    { 0xACu, 0xAAu }, /* not sign */
    { 0xB0u, 0xF8u }, /* degree */
    { 0xB1u, 0xF1u }, /* +/- */
    { 0xB2u, 0xFDu }, /* superscript 2 */
    { 0xB5u, 0xE6u }, /* micro */
    { 0xB7u, 0xFAu }, /* middle dot */
    { 0xBAu, 0xA7u }, /* masculine ordinal */
    { 0xBBu, 0xAFu }, /* >> */
    { 0xBCu, 0xACu }, /* 1/4 */
    { 0xBDu, 0xABu }, /* 1/2 */
    { 0xBFu, 0xA8u }, /* inverted ? */
    { 0xC4u, 0x8Eu }, /* A diaeresis */
    { 0xC5u, 0x8Fu }, /* A ring */
    { 0xC6u, 0x92u }, /* AE */
    { 0xC7u, 0x80u }, /* C cedilla */
    { 0xC9u, 0x90u }, /* E acute */
    { 0xD1u, 0xA5u }, /* N tilde */
    { 0xD6u, 0x99u }, /* O diaeresis */
    { 0xDCu, 0x9Au }, /* U diaeresis */
    { 0xDFu, 0xE1u }, /* sharp s */
    { 0xE0u, 0x85u }, /* a grave */
    { 0xE1u, 0xA0u }, /* a acute */
    { 0xE2u, 0x83u }, /* a circumflex */
    { 0xE4u, 0x84u }, /* a diaeresis */
    { 0xE5u, 0x86u }, /* a ring */
    { 0xE6u, 0x91u }, /* ae */
    { 0xE7u, 0x87u }, /* c cedilla */
    { 0xE8u, 0x8Au }, /* e grave */
    { 0xE9u, 0x82u }, /* e acute */
    { 0xEAu, 0x88u }, /* e circumflex */
    { 0xEBu, 0x89u }, /* e diaeresis */
    { 0xECu, 0x8Du }, /* i grave */
    { 0xEDu, 0xA1u }, /* i acute */
    { 0xEEu, 0x8Cu }, /* i circumflex */
    { 0xEFu, 0x8Bu }, /* i diaeresis */
    { 0xF1u, 0xA4u }, /* n tilde */
    { 0xF2u, 0x95u }, /* o grave */
    { 0xF3u, 0xA2u }, /* o acute */
    { 0xF4u, 0x93u }, /* o circumflex */
    { 0xF6u, 0x94u }, /* o diaeresis */
    { 0xF7u, 0xF6u }, /* division */
    { 0xF9u, 0x97u }, /* u grave */
    { 0xFAu, 0xA3u }, /* u acute */
    { 0xFBu, 0x96u }, /* u circumflex */
    { 0xFCu, 0x81u }, /* u diaeresis */
    { 0xFFu, 0x98u }  /* y diaeresis */
};

#define ANSI_OEM_PAIR_LEN (sizeof(g_ansi_oem_pairs) / sizeof(g_ansi_oem_pairs[0]))

/* --- Static string helper (no libc/memcpy imports) --- */

static uint32_t copy_str_trunc(const char *src, uint8_t *dst, uint32_t cap) {
    uint32_t i = 0u;
    if (dst == (uint8_t *)0 || cap == 0u) {
        return 0u;
    }
    while (src[i] != '\0' && i + 1u < cap) {
        dst[i] = (uint8_t)src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

/* --- KEYNAME / KEYNAME_EXT lookup from kbdus.txt --- */

static const char *lookup_key_name(uint32_t sc, uint32_t extended) {
    if (extended) {
        switch (sc) {
            case 0x1Cu: return "Num Enter";
            case 0x1Du: return "Right Ctrl";
            case 0x35u: return "Num /";
            case 0x37u: return "Prnt Scrn";
            case 0x38u: return "Right Alt";
            case 0x45u: return "Num Lock";
            case 0x46u: return "Break";
            case 0x47u: return "Home";
            case 0x48u: return "Up";
            case 0x49u: return "Page Up";
            case 0x4Bu: return "Left";
            case 0x4Du: return "Right";
            case 0x4Fu: return "End";
            case 0x50u: return "Down";
            case 0x51u: return "Page Down";
            case 0x52u: return "Insert";
            case 0x53u: return "Delete";
            case 0x56u: return "Help";
            case 0x5Bu: return "Left Windows";
            case 0x5Cu: return "Right Windows";
            case 0x5Du: return "Application";
            default:    break;
        }
    }
    switch (sc) {
        case 0x01u: return "Esc";
        case 0x02u: return "1";
        case 0x03u: return "2";
        case 0x04u: return "3";
        case 0x05u: return "4";
        case 0x06u: return "5";
        case 0x07u: return "6";
        case 0x08u: return "7";
        case 0x09u: return "8";
        case 0x0Au: return "9";
        case 0x0Bu: return "0";
        case 0x0Cu: return "-";
        case 0x0Du: return "=";
        case 0x0Eu: return "Backspace";
        case 0x0Fu: return "Tab";
        case 0x10u: return "Q";
        case 0x11u: return "W";
        case 0x12u: return "E";
        case 0x13u: return "R";
        case 0x14u: return "T";
        case 0x15u: return "Y";
        case 0x16u: return "U";
        case 0x17u: return "I";
        case 0x18u: return "O";
        case 0x19u: return "P";
        case 0x1Au: return "[";
        case 0x1Bu: return "]";
        case 0x1Cu: return "Enter";
        case 0x1Du: return "Ctrl";
        case 0x1Eu: return "A";
        case 0x1Fu: return "S";
        case 0x20u: return "D";
        case 0x21u: return "F";
        case 0x22u: return "G";
        case 0x23u: return "H";
        case 0x24u: return "J";
        case 0x25u: return "K";
        case 0x26u: return "L";
        case 0x27u: return ";";
        case 0x28u: return "'";
        case 0x29u: return "`";
        case 0x2Au: return "Shift";
        case 0x2Bu: return "\\";
        case 0x2Cu: return "Z";
        case 0x2Du: return "X";
        case 0x2Eu: return "C";
        case 0x2Fu: return "V";
        case 0x30u: return "B";
        case 0x31u: return "N";
        case 0x32u: return "M";
        case 0x33u: return ",";
        case 0x34u: return ".";
        case 0x35u: return "/";
        case 0x36u: return "Right Shift";
        case 0x37u: return "Num *";
        case 0x38u: return "Alt";
        case 0x39u: return "Space";
        case 0x3Au: return "Caps Lock";
        case 0x3Bu: return "F1";
        case 0x3Cu: return "F2";
        case 0x3Du: return "F3";
        case 0x3Eu: return "F4";
        case 0x3Fu: return "F5";
        case 0x40u: return "F6";
        case 0x41u: return "F7";
        case 0x42u: return "F8";
        case 0x43u: return "F9";
        case 0x44u: return "F10";
        case 0x45u: return "Pause";
        case 0x46u: return "Scroll Lock";
        case 0x47u: return "Num 7";
        case 0x48u: return "Num 8";
        case 0x49u: return "Num 9";
        case 0x4Au: return "Num -";
        case 0x4Bu: return "Num 4";
        case 0x4Cu: return "Num 5";
        case 0x4Du: return "Num 6";
        case 0x4Eu: return "Num +";
        case 0x4Fu: return "Num 1";
        case 0x50u: return "Num 2";
        case 0x51u: return "Num 3";
        case 0x52u: return "Num 0";
        case 0x53u: return "Num Del";
        case 0x54u: return "Sys Req";
        case 0x57u: return "F11";
        case 0x58u: return "F12";
        default:    return (const char *)0;
    }
}

/* ============================================================================
 * Exported API
 * ============================================================================ */

WASM_EXPORT
void kbd16_reset_state(void) {
    uint32_t i;
    g_kbd_type = 4u;
    g_kbd_subtype = 0u;
    g_kbd_num_func = 12u;
    g_kbd_code_page = 437u;
    g_sys_req = 0u;
    g_mod_mask = 0u;
    for (i = 0u; i < 256u; i++) {
        g_key_down[i] = 0u;
    }
    for (i = 0u; i < 64u; i++) {
        g_scratch_buf[i] = 0u;
    }
}

WASM_EXPORT
uint32_t kbd16_get_scratch_buf(void) {
    return (uint32_t)(uintptr_t)&g_scratch_buf[0];
}

/* Inquire() KBINFO fields from kbdlocal.asm */
WASM_EXPORT
uint32_t kbd16_inquire_info(uint32_t field) {
    switch (field) {
        case 0u: return 255u;           /* BeginRange1 (non-DBCS ROW) */
        case 1u: return 254u;           /* EndRange1 */
        case 2u: return 255u;           /* BeginRange2 */
        case 3u: return 254u;           /* EndRange2 */
        case 4u: return 4u;             /* ToAscii state bytes (MAX 4) */
        case 5u: return g_kbd_num_func; /* number of function keys */
        default: return 0u;
    }
}

WASM_EXPORT
uint32_t kbd16_get_info(uint32_t out_ptr) {
    uint8_t *p = (uint8_t *)(uintptr_t)out_ptr;
    if (p == (uint8_t *)0) {
        return 0u;
    }
    p[0] = 255u;
    p[1] = 254u;
    p[2] = 255u;
    p[3] = 254u;
    p[4] = 4u;
    p[5] = 0u;
    p[6] = (uint8_t)(g_kbd_num_func & 0xFFu);
    p[7] = (uint8_t)((g_kbd_num_func >> 8) & 0xFFu);
    return 8u;
}

/* GetKeyboardType(0=type, 1=subtype, 2=num function keys) */
WASM_EXPORT
uint32_t kbd16_get_keyboard_type(uint32_t nTypeFlag) {
    switch (nTypeFlag) {
        case 0u: return g_kbd_type;
        case 1u: return g_kbd_subtype;
        case 2u: return g_kbd_num_func;
        default: return 0u;
    }
}

WASM_EXPORT
uint32_t kbd16_set_keyboard_type(uint32_t type, uint32_t subtype, uint32_t num_func) {
    if (type < 1u || type > 7u) {
        return 0u;
    }
    g_kbd_type = type;
    g_kbd_subtype = subtype;
    g_kbd_num_func = num_func;
    return 1u;
}

/* GetKBCodePage() */
WASM_EXPORT
uint32_t kbd16_get_kb_code_page(void) {
    return g_kbd_code_page;
}

/* EnableKBSysReq() from kbdlocal.asm */
WASM_EXPORT
uint32_t kbd16_enable_sysreq(uint32_t fSysParm) {
    if ((fSysParm & 0x01u) != 0u) g_sys_req |= 0x01u;
    if ((fSysParm & 0x02u) != 0u) g_sys_req &= (uint8_t)(~0x01u);
    if ((fSysParm & 0x04u) != 0u) g_sys_req |= 0x02u;
    if ((fSysParm & 0x08u) != 0u) g_sys_req &= (uint8_t)(~0x02u);
    return (uint32_t)g_sys_req;
}

/* Scan code (Set 1, 0x01..0x58 + optional E0 extended flag) -> VK_* */
WASM_EXPORT
uint32_t kbd16_sc_to_vk(uint32_t sc, uint32_t extended) {
    uint32_t code = sc & 0x7Fu;
    if (extended != 0u) {
        uint8_t evk = sc_ext_to_vk(code);
        if (evk != 0u) {
            return (uint32_t)evk;
        }
    }
    if (code <= 0x58u) {
        return (uint32_t)g_sc_to_vk_ex[code];
    }
    return 0u;
}

/* VK_* -> Set 1 scan code (bits 0..7) plus 0xE000 flag if extended */
WASM_EXPORT
uint32_t kbd16_vk_to_sc_ex(uint32_t vk) {
    uint32_t v = vk & 0xFFu;
    uint32_t sc;

    /* Check extended-only keys first */
    switch (v) {
        case VK_DIVIDE:   return 0xE035u;
        case VK_RCONTROL: return 0xE01Du;
        case VK_RMENU:    return 0xE038u;
        case VK_NUMLOCK:  return 0xE045u;
        case VK_CANCEL:   return 0xE046u;
        case VK_HOME:     return 0xE047u;
        case VK_UP:       return 0xE048u;
        case VK_PRIOR:    return 0xE049u;
        case VK_LEFT:     return 0xE04Bu;
        case VK_RIGHT:    return 0xE04Du;
        case VK_END:      return 0xE04Fu;
        case VK_DOWN:     return 0xE050u;
        case VK_NEXT:     return 0xE051u;
        case VK_INSERT:   return 0xE052u;
        case VK_DELETE:   return 0xE053u;
        case VK_HELP:     return 0xE056u;
        case VK_LWIN:     return 0xE05Bu;
        case VK_RWIN:     return 0xE05Cu;
        case VK_APPS:     return 0xE05Du;
        case VK_SNAPSHOT: return 0xE037u;
        case VK_SHIFT:    return 0x2Au;
        case VK_CONTROL:  return 0x1Du;
        case VK_MENU:     return 0x38u;
        default:          break;
    }

    for (sc = 1u; sc <= 0x58u; sc++) {
        if (g_sc_to_vk_ex[sc] == (uint8_t)v) {
            return sc;
        }
    }
    return 0u;
}

WASM_EXPORT
uint32_t kbd16_vk_to_sc(uint32_t vk) {
    return kbd16_vk_to_sc_ex(vk) & 0xFFu;
}

/* ToAscii-style translation with explicit modifier bitmask */
WASM_EXPORT
uint32_t kbd16_to_ascii(uint32_t vk, uint32_t sc, uint32_t mod_flags) {
    uint32_t v = vk & 0xFFu;
    uint32_t shift = ((mod_flags & KBD_MOD_SHIFT_ANY) != 0u) ? 1u : 0u;
    uint32_t ctrl = ((mod_flags & KBD_MOD_CTRL_ANY) != 0u) ? 1u : 0u;
    uint32_t caps = ((mod_flags & KBD_MOD_CAPSLOCK) != 0u) ? 1u : 0u;
    uint32_t numlock = ((mod_flags & KBD_MOD_NUMLOCK) != 0u) ? 1u : 0u;
    uint32_t i;

    (void)sc;

    /* Alt-modified keys do not produce normal ASCII */
    if ((mod_flags & KBD_MOD_ALT_ANY) != 0u && ctrl == 0u) {
        return 0u;
    }

    /* Letters A..Z */
    if (v >= 'A' && v <= 'Z') {
        if (ctrl != 0u) {
            return v - 'A' + 1u;
        }
        return (shift ^ caps) ? v : (v + 32u);
    }

    /* Numpad digits when NumLock is active and Shift is not held */
    if (v >= VK_NUMPAD0 && v <= VK_NUMPAD9) {
        if (numlock != 0u && shift == 0u && ctrl == 0u) {
            return '0' + (v - VK_NUMPAD0);
        }
        return 0u;
    }

    for (i = 0u; i < VK_CHAR_TABLE_LEN; i++) {
        if (g_vk_char_table[i].vk == (uint8_t)v) {
            if (ctrl != 0u) {
                if (g_vk_char_table[i].ctrl != 0xFFu) {
                    /* Match kbdus.txt: Ctrl+Shift+2 = 0x00, Ctrl+Shift+6 = 0x1E */
                    if ((v == '2' || v == '6') && shift == 0u) {
                        return 0u;
                    }
                    return (uint32_t)g_vk_char_table[i].ctrl;
                }
                return 0u;
            }
            return (uint32_t)(shift ? g_vk_char_table[i].shifted
                                    : g_vk_char_table[i].normal);
        }
    }
    return 0u;
}

/* ToAscii using internal driver modifier state */
WASM_EXPORT
uint32_t kbd16_to_ascii_state(uint32_t vk, uint32_t sc) {
    return kbd16_to_ascii(vk, sc, g_mod_mask);
}

/* MapVirtualKey(uCode, uMapType) */
WASM_EXPORT
uint32_t kbd16_map_virtual_key(uint32_t uCode, uint32_t uMapType) {
    switch (uMapType) {
        case MAPVK_VK_TO_VSC:
            return kbd16_vk_to_sc(uCode);

        case MAPVK_VSC_TO_VK: {
            uint32_t ext = ((uCode & 0xFF00u) == 0xE000u) ? 1u : 0u;
            uint8_t vk = (uint8_t)kbd16_sc_to_vk(uCode & 0xFFu, ext);
            return (uint32_t)vk_collapse_lr(vk);
        }

        case MAPVK_VK_TO_CHAR: {
            uint32_t v = uCode & 0xFFu;
            if (v >= 'A' && v <= 'Z') {
                return v;
            }
            return kbd16_to_ascii(v, 0u, 0u);
        }

        case MAPVK_VSC_TO_VK_EX: {
            uint32_t ext = ((uCode & 0xFF00u) == 0xE000u) ? 1u : 0u;
            return kbd16_sc_to_vk(uCode & 0xFFu, ext);
        }

        default:
            return 0u;
    }
}

/* VkKeyScan(ch): returns (shift_state << 8) | vk, or 0xFFFF if unmappable.
 * shift_state bits: 0x01=Shift, 0x02=Ctrl, 0x04=Alt */
WASM_EXPORT
uint32_t kbd16_vk_key_scan(uint32_t ch) {
    uint32_t c = ch & 0xFFu;
    uint32_t i;

    if (c >= 'a' && c <= 'z') {
        return (c - 32u);
    }
    if (c >= 'A' && c <= 'Z') {
        return 0x0100u | c;
    }

    for (i = 0u; i < VK_CHAR_TABLE_LEN; i++) {
        uint8_t vk = g_vk_char_table[i].vk;
        if (vk >= VK_MULTIPLY && vk <= VK_DIVIDE) {
            continue;
        }
        if (g_vk_char_table[i].normal == (uint8_t)c) {
            return (uint32_t)vk;
        }
        if (g_vk_char_table[i].shifted == (uint8_t)c) {
            return 0x0100u | (uint32_t)vk;
        }
    }

    /* Ctrl+A..Z control codes 0x01..0x1A (excluding BS/TAB/CR already matched) */
    if (c >= 0x01u && c <= 0x1Au) {
        return 0x0200u | ('A' + c - 1u);
    }
    /* Ctrl+[ = 0x1B (ESC matched above), Ctrl+\ = 0x1C, Ctrl+] = 0x1D,
     * Ctrl+Shift+6 = 0x1E, Ctrl+- = 0x1F */
    if (c == 0x1Cu) return 0x0200u | VK_OEM_5;
    if (c == 0x1Du) return 0x0200u | VK_OEM_6;
    if (c == 0x1Eu) return 0x0300u | '6';
    if (c == 0x1Fu) return 0x0200u | VK_OEM_MINUS;

    return 0xFFFFu;
}

/* OemKeyScan(wOemChar): returns (shift_state << 16) | sc, or 0xFFFFFFFF */
WASM_EXPORT
uint32_t kbd16_oem_key_scan(uint32_t oem_ch) {
    uint32_t vk_res = kbd16_vk_key_scan(oem_ch);
    uint32_t vk;
    uint32_t shift_state;
    uint32_t sc;

    if (vk_res == 0xFFFFu) {
        return 0xFFFFFFFFu;
    }
    vk = vk_res & 0xFFu;
    shift_state = (vk_res >> 8) & 0xFFu;
    sc = kbd16_vk_to_sc(vk);
    if (sc == 0u) {
        return 0xFFFFFFFFu;
    }
    return (shift_state << 16) | sc;
}

/* --- Modifier / toggle state helpers --- */

WASM_EXPORT
uint32_t kbd16_get_modifiers(void) {
    return g_mod_mask;
}

WASM_EXPORT
void kbd16_set_modifiers(uint32_t mask) {
    g_mod_mask = mask & 0x01FFu;
}

WASM_EXPORT
uint32_t kbd16_is_shift_down(void) {
    return ((g_mod_mask & KBD_MOD_SHIFT_ANY) != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t kbd16_is_ctrl_down(void) {
    return ((g_mod_mask & KBD_MOD_CTRL_ANY) != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t kbd16_is_alt_down(void) {
    return ((g_mod_mask & KBD_MOD_ALT_ANY) != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t kbd16_get_key_state(uint32_t vk) {
    uint32_t v = vk & 0xFFu;
    uint32_t st = g_key_down[v] ? 0x80u : 0x00u;

    if (v == VK_SHIFT && kbd16_is_shift_down()) st |= 0x80u;
    if (v == VK_CONTROL && kbd16_is_ctrl_down()) st |= 0x80u;
    if (v == VK_MENU && kbd16_is_alt_down()) st |= 0x80u;
    if (v == VK_CAPITAL && (g_mod_mask & KBD_MOD_CAPSLOCK)) st |= 0x01u;
    if (v == VK_NUMLOCK && (g_mod_mask & KBD_MOD_NUMLOCK)) st |= 0x01u;
    if (v == VK_SCROLL && (g_mod_mask & KBD_MOD_SCROLLLOCK)) st |= 0x01u;

    return st;
}

/* Update modifier/toggle/keystate tracking on a hardware Set 1 scancode event */
WASM_EXPORT
uint32_t kbd16_process_sc_event(uint32_t sc, uint32_t extended, uint32_t is_break) {
    uint32_t vk = kbd16_sc_to_vk(sc, extended);
    uint32_t down = (is_break == 0u) ? 1u : 0u;

    if (vk == 0u || vk >= 256u) {
        return g_mod_mask;
    }

    g_key_down[vk] = (uint8_t)down;

    switch (vk) {
        case VK_LSHIFT:
            if (down) g_mod_mask |= KBD_MOD_LSHIFT; else g_mod_mask &= ~KBD_MOD_LSHIFT;
            break;
        case VK_RSHIFT:
            if (down) g_mod_mask |= KBD_MOD_RSHIFT; else g_mod_mask &= ~KBD_MOD_RSHIFT;
            break;
        case VK_LCONTROL:
            if (down) g_mod_mask |= KBD_MOD_LCTRL; else g_mod_mask &= ~KBD_MOD_LCTRL;
            break;
        case VK_RCONTROL:
            if (down) g_mod_mask |= KBD_MOD_RCTRL; else g_mod_mask &= ~KBD_MOD_RCTRL;
            break;
        case VK_LMENU:
            if (down) g_mod_mask |= KBD_MOD_LALT; else g_mod_mask &= ~KBD_MOD_LALT;
            break;
        case VK_RMENU:
            if (down) g_mod_mask |= KBD_MOD_RALT; else g_mod_mask &= ~KBD_MOD_RALT;
            break;
        case VK_CAPITAL:
            if (down) g_mod_mask ^= KBD_MOD_CAPSLOCK;
            break;
        case VK_NUMLOCK:
            if (down) g_mod_mask ^= KBD_MOD_NUMLOCK;
            break;
        case VK_SCROLL:
            if (down) g_mod_mask ^= KBD_MOD_SCROLLLOCK;
            break;
        default:
            break;
    }

    return g_mod_mask;
}

/* GetKeyNameText(lParam, lpString, nSize)
 * lParam bits 16..23: scan code; bit 24: extended; bit 25: don't care L/R */
WASM_EXPORT
uint32_t kbd16_get_key_name_text(uint32_t lParam, uint32_t buf_ptr, uint32_t nSize) {
    uint32_t sc = (lParam >> 16) & 0x7Fu;
    uint32_t extended = (lParam >> 24) & 0x01u;
    uint32_t dont_care = (lParam >> 25) & 0x01u;
    const char *name;
    uint8_t *dst = (uint8_t *)(uintptr_t)buf_ptr;

    if (dst == (uint8_t *)0 || nSize == 0u) {
        return 0u;
    }

    if (dont_care != 0u) {
        if (sc == 0x36u && extended == 0u) {
            sc = 0x2Au; /* RShift -> Shift */
        } else if ((sc == 0x1Du || sc == 0x38u) && extended != 0u) {
            extended = 0u; /* RCtrl -> Ctrl, RAlt -> Alt */
        }
    }

    name = lookup_key_name(sc, extended);
    if (name == (const char *)0) {
        dst[0] = 0u;
        return 0u;
    }
    return copy_str_trunc(name, dst, nSize);
}

/* --- AnsiToOem / OemToAnsi helpers (CP1252 <-> CP437) --- */

WASM_EXPORT
uint32_t kbd16_ansi_to_oem_char(uint32_t ch) {
    uint32_t c = ch & 0xFFu;
    uint32_t i;
    if (c < 0x80u) {
        return c;
    }
    for (i = 0u; i < ANSI_OEM_PAIR_LEN; i++) {
        if (g_ansi_oem_pairs[i].ansi == (uint8_t)c) {
            return (uint32_t)g_ansi_oem_pairs[i].oem;
        }
    }
    return c;
}

WASM_EXPORT
uint32_t kbd16_oem_to_ansi_char(uint32_t ch) {
    uint32_t c = ch & 0xFFu;
    uint32_t i;
    if (c < 0x80u) {
        return c;
    }
    for (i = 0u; i < ANSI_OEM_PAIR_LEN; i++) {
        if (g_ansi_oem_pairs[i].oem == (uint8_t)c) {
            return (uint32_t)g_ansi_oem_pairs[i].ansi;
        }
    }
    return c;
}

WASM_EXPORT
uint32_t kbd16_ansi_to_oem_buff(uint32_t src_ptr, uint32_t dst_ptr, uint32_t len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t i;
    if (src == (const uint8_t *)0 || dst == (uint8_t *)0) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        dst[i] = (uint8_t)kbd16_ansi_to_oem_char((uint32_t)src[i]);
    }
    return 1u;
}

WASM_EXPORT
uint32_t kbd16_oem_to_ansi_buff(uint32_t src_ptr, uint32_t dst_ptr, uint32_t len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)src_ptr;
    uint8_t *dst = (uint8_t *)(uintptr_t)dst_ptr;
    uint32_t i;
    if (src == (const uint8_t *)0 || dst == (uint8_t *)0) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        dst[i] = (uint8_t)kbd16_oem_to_ansi_char((uint32_t)src[i]);
    }
    return 1u;
}
