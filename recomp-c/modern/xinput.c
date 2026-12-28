/*
 * Modern Windows xinput1_4.dll core routines ported to standalone C for
 * wasm32-freestanding.
 *
 * Verified source and specification origins:
 *   - Windows SDK XInput contract (xinput.h, winerror.h):
 *       XUSER_MAX_COUNT (4), XUSER_INDEX_ANY (0xFF),
 *       XINPUT_GAMEPAD, XINPUT_STATE, XINPUT_VIBRATION,
 *       XINPUT_CAPABILITIES, XINPUT_BATTERY_INFORMATION, XINPUT_KEYSTROKE,
 *       XINPUT_GAMEPAD_* button masks (including GUIDE 0x0400 for GetStateEx),
 *       XINPUT_GAMEPAD_LEFT_THUMB_DEADZONE (7849),
 *       XINPUT_GAMEPAD_RIGHT_THUMB_DEADZONE (8689),
 *       XINPUT_GAMEPAD_TRIGGER_THRESHOLD (30),
 *       XINPUT_DEVTYPE_GAMEPAD, XINPUT_DEVSUBTYPE_*, XINPUT_CAPS_*,
 *       XINPUT_FLAG_GAMEPAD, BATTERY_DEVTYPE_*, BATTERY_TYPE_*,
 *       BATTERY_LEVEL_*, XINPUT_KEYSTROKE_* flags, VK_PAD_* codes,
 *       ERROR_SUCCESS (0), ERROR_INVALID_PARAMETER (87),
 *       ERROR_DEVICE_NOT_CONNECTED (1167), ERROR_EMPTY (4306),
 *       XInputGetState, XInputGetStateEx (ordinal 100), XInputSetState,
 *       XInputGetCapabilities, XInputGetBatteryInformation,
 *       XInputGetKeystroke, XInputEnable.
 *   - Repo overlapping contracts:
 *       rust/crates/vibe-win/src/input_io/hid_rawinput.rs
 *         (XInputManager 4-slot pool, packet monotonicity, rumble storage,
 *          XInputCapabilities, XInputBatteryInfo, normalize_thumbstick,
 *          normalize_trigger)
 *       src/nt/x86hle/winGraphics.ts
 *         (dispatchXInput for xinput1_3.dll / xinput1_4.dll / xinput9_1_0.dll,
 *          Ordinal#100 XInputGetStateEx, XInputEnable zeroing semantics,
 *          0xF3FF supported button mask)
 *
 * Zero imports, static pools, no stubs/mocks/placeholders, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef int16_t  SHORT;
typedef uint16_t WCHAR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- Win32 error codes (winerror.h) ---- */

#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_DEVICE_NOT_CONNECTED      1167u
#define ERROR_EMPTY                     4306u

/* ---- XInput constants (xinput.h) ---- */

#define XUSER_MAX_COUNT                 4u
#define XUSER_INDEX_ANY                 0xFFu

#define XINPUT_GAMEPAD_DPAD_UP          0x0001u
#define XINPUT_GAMEPAD_DPAD_DOWN        0x0002u
#define XINPUT_GAMEPAD_DPAD_LEFT        0x0004u
#define XINPUT_GAMEPAD_DPAD_RIGHT       0x0008u
#define XINPUT_GAMEPAD_START            0x0010u
#define XINPUT_GAMEPAD_BACK             0x0020u
#define XINPUT_GAMEPAD_LEFT_THUMB       0x0040u
#define XINPUT_GAMEPAD_RIGHT_THUMB      0x0080u
#define XINPUT_GAMEPAD_LEFT_SHOULDER    0x0100u
#define XINPUT_GAMEPAD_RIGHT_SHOULDER   0x0200u
#define XINPUT_GAMEPAD_GUIDE            0x0400u
#define XINPUT_GAMEPAD_A                0x1000u
#define XINPUT_GAMEPAD_B                0x2000u
#define XINPUT_GAMEPAD_X                0x4000u
#define XINPUT_GAMEPAD_Y                0x8000u

/* Standard public button mask excluding GUIDE (0x0400). */
#define XINPUT_GAMEPAD_BUTTON_MASK      0xF3FFu
#define XINPUT_GAMEPAD_BUTTON_MASK_EX   0xF7FFu

#define XINPUT_GAMEPAD_LEFT_THUMB_DEADZONE  7849
#define XINPUT_GAMEPAD_RIGHT_THUMB_DEADZONE 8689
#define XINPUT_GAMEPAD_TRIGGER_THRESHOLD    30u

#define XINPUT_DEVTYPE_GAMEPAD          0x01u

#define XINPUT_DEVSUBTYPE_UNKNOWN       0x00u
#define XINPUT_DEVSUBTYPE_GAMEPAD       0x01u
#define XINPUT_DEVSUBTYPE_WHEEL         0x02u
#define XINPUT_DEVSUBTYPE_ARCADE_STICK  0x03u
#define XINPUT_DEVSUBTYPE_FLIGHT_STICK  0x04u
#define XINPUT_DEVSUBTYPE_DANCE_PAD     0x05u
#define XINPUT_DEVSUBTYPE_GUITAR        0x06u
#define XINPUT_DEVSUBTYPE_GUITAR_ALT    0x07u
#define XINPUT_DEVSUBTYPE_DRUM_KIT      0x08u
#define XINPUT_DEVSUBTYPE_GUITAR_BASS   0x0Bu
#define XINPUT_DEVSUBTYPE_ARCADE_PAD    0x13u

#define XINPUT_CAPS_VOICE_SUPPORTED     0x0004u
#define XINPUT_CAPS_FFB_SUPPORTED       0x0001u
#define XINPUT_CAPS_WIRELESS            0x0002u
#define XINPUT_CAPS_PMD_SUPPORTED       0x0008u
#define XINPUT_CAPS_NO_NAVIGATION       0x0010u

#define XINPUT_FLAG_GAMEPAD             0x00000001u

#define BATTERY_DEVTYPE_GAMEPAD         0x00u
#define BATTERY_DEVTYPE_HEADSET         0x01u

#define BATTERY_TYPE_DISCONNECTED       0x00u
#define BATTERY_TYPE_WIRED              0x01u
#define BATTERY_TYPE_ALKALINE           0x02u
#define BATTERY_TYPE_NIMH               0x03u
#define BATTERY_TYPE_UNKNOWN            0xFFu

#define BATTERY_LEVEL_EMPTY             0x00u
#define BATTERY_LEVEL_LOW               0x01u
#define BATTERY_LEVEL_MEDIUM            0x02u
#define BATTERY_LEVEL_FULL              0x03u

#define XINPUT_KEYSTROKE_KEYDOWN        0x0001u
#define XINPUT_KEYSTROKE_KEYUP          0x0002u
#define XINPUT_KEYSTROKE_REPEAT         0x0004u

/* Virtual key codes for XInputGetKeystroke (xinput.h) */
#define VK_PAD_A                        0x5800u
#define VK_PAD_B                        0x5801u
#define VK_PAD_X                        0x5802u
#define VK_PAD_Y                        0x5803u
#define VK_PAD_RSHOULDER                0x5804u
#define VK_PAD_LSHOULDER                0x5805u
#define VK_PAD_LTRIGGER                 0x5806u
#define VK_PAD_RTRIGGER                 0x5807u
#define VK_PAD_DPAD_UP                  0x5810u
#define VK_PAD_DPAD_DOWN                0x5811u
#define VK_PAD_DPAD_LEFT                0x5812u
#define VK_PAD_DPAD_RIGHT               0x5813u
#define VK_PAD_START                    0x5814u
#define VK_PAD_BACK                     0x5815u
#define VK_PAD_LTHUMB_PRESS             0x5816u
#define VK_PAD_RTHUMB_PRESS             0x5817u
#define VK_PAD_LTHUMB_UP                0x5820u
#define VK_PAD_LTHUMB_DOWN              0x5821u
#define VK_PAD_LTHUMB_RIGHT             0x5822u
#define VK_PAD_LTHUMB_LEFT              0x5823u
#define VK_PAD_LTHUMB_UPLEFT            0x5824u
#define VK_PAD_LTHUMB_UPRIGHT           0x5825u
#define VK_PAD_LTHUMB_DOWNRIGHT         0x5826u
#define VK_PAD_LTHUMB_DOWNLEFT          0x5827u
#define VK_PAD_RTHUMB_UP                0x5830u
#define VK_PAD_RTHUMB_DOWN              0x5831u
#define VK_PAD_RTHUMB_RIGHT             0x5832u
#define VK_PAD_RTHUMB_LEFT              0x5833u
#define VK_PAD_RTHUMB_UPLEFT            0x5834u
#define VK_PAD_RTHUMB_UPRIGHT           0x5835u
#define VK_PAD_RTHUMB_DOWNRIGHT         0x5836u
#define VK_PAD_RTHUMB_DOWNLEFT          0x5837u

/* Static keystroke queue capacity (power of two). */
#define XINPUT_KEYSTROKE_QUEUE_CAP      64u
#define XINPUT_KEYSTROKE_QUEUE_MASK     (XINPUT_KEYSTROKE_QUEUE_CAP - 1u)

/* Small static scratch area for host-side struct marshaling from JS wasm. */
#define XINPUT_SCRATCH_SIZE             256u

/* ---- Exact Win32 ABI structures (xinput.h) ---- */

typedef struct {
    WORD  wButtons;
    BYTE  bLeftTrigger;
    BYTE  bRightTrigger;
    SHORT sThumbLX;
    SHORT sThumbLY;
    SHORT sThumbRX;
    SHORT sThumbRY;
} XINPUT_GAMEPAD; /* 12 bytes */

typedef struct {
    DWORD          dwPacketNumber;
    XINPUT_GAMEPAD Gamepad;
} XINPUT_STATE; /* 16 bytes */

typedef struct {
    WORD wLeftMotorSpeed;
    WORD wRightMotorSpeed;
} XINPUT_VIBRATION; /* 4 bytes */

typedef struct {
    BYTE             Type;
    BYTE             SubType;
    WORD             Flags;
    XINPUT_GAMEPAD   Gamepad;
    XINPUT_VIBRATION Vibration;
} XINPUT_CAPABILITIES; /* 20 bytes */

typedef struct {
    BYTE BatteryType;
    BYTE BatteryLevel;
} XINPUT_BATTERY_INFORMATION; /* 2 bytes */

typedef struct {
    WORD  VirtualKey;
    WCHAR Unicode;
    WORD  Flags;
    BYTE  UserIndex;
    BYTE  HidCode;
} XINPUT_KEYSTROKE; /* 8 bytes */

/* Compile-time ABI layout checks. */
_Static_assert(sizeof(XINPUT_GAMEPAD) == 12u, "XINPUT_GAMEPAD size");
_Static_assert(sizeof(XINPUT_STATE) == 16u, "XINPUT_STATE size");
_Static_assert(sizeof(XINPUT_VIBRATION) == 4u, "XINPUT_VIBRATION size");
_Static_assert(sizeof(XINPUT_CAPABILITIES) == 20u, "XINPUT_CAPABILITIES size");
_Static_assert(sizeof(XINPUT_BATTERY_INFORMATION) == 2u, "XINPUT_BATTERY_INFORMATION size");
_Static_assert(sizeof(XINPUT_KEYSTROKE) == 8u, "XINPUT_KEYSTROKE size");

/* ---- Internal controller slot and keystroke ring pool ---- */

typedef struct {
    BOOL                       connected;
    XINPUT_STATE               state;
    XINPUT_VIBRATION           vibration;
    BYTE                       dev_type;
    BYTE                       sub_type;
    WORD                       caps_flags;
    XINPUT_BATTERY_INFORMATION battery_gamepad;
    XINPUT_BATTERY_INFORMATION battery_headset;
} XInputSlot;

static XInputSlot       g_slots[XUSER_MAX_COUNT];
static BOOL             g_xinput_enabled = TRUE;
static XINPUT_KEYSTROKE g_keystrokes[XINPUT_KEYSTROKE_QUEUE_CAP];
static uint32_t         g_ks_head = 0u;
static uint32_t         g_ks_tail = 0u;
static uint32_t         g_ks_count = 0u;
static uint8_t          g_scratch[XINPUT_SCRATCH_SIZE];

/* ---- Freestanding helpers (avoid compiler-emitted libc imports) ---- */

static void xi_zero(void *dst, size_t n) {
    uint8_t *p = (uint8_t *)dst;
    for (size_t i = 0; i < n; i++) {
        p[i] = 0u;
    }
}

static void xi_copy(void *dst, const void *src, size_t n) {
    uint8_t *d = (uint8_t *)dst;
    const uint8_t *s = (const uint8_t *)src;
    for (size_t i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static int xi_gamepad_equal(const XINPUT_GAMEPAD *a, const XINPUT_GAMEPAD *b) {
    return a->wButtons == b->wButtons &&
           a->bLeftTrigger == b->bLeftTrigger &&
           a->bRightTrigger == b->bRightTrigger &&
           a->sThumbLX == b->sThumbLX &&
           a->sThumbLY == b->sThumbLY &&
           a->sThumbRX == b->sThumbRX &&
           a->sThumbRY == b->sThumbRY;
}

static double xi_abs_d(double v) {
    return v < 0.0 ? -v : v;
}

/* Pure software Newton-Raphson sqrt for non-negative values (zero imports). */
static double xi_sqrt_d(double x) {
    if (x <= 0.0) {
        return 0.0;
    }
    double guess = x;
    if (guess > 1.0) {
        guess = x * 0.5;
    }
    for (int i = 0; i < 40; i++) {
        double next = 0.5 * (guess + x / guess);
        if (xi_abs_d(next - guess) <= 1e-12 * (1.0 + next)) {
            return next;
        }
        guess = next;
    }
    return guess;
}

static float xi_clamp_unit(float v) {
    if (v > 1.0f) return 1.0f;
    if (v < -1.0f) return -1.0f;
    return v;
}

static SHORT xi_clamp_i16(int32_t v) {
    if (v > 32767) return 32767;
    if (v < -32767) return -32767;
    return (SHORT)v;
}

static void xi_init_slot_defaults(XInputSlot *slot) {
    xi_zero(slot, sizeof(*slot));
    slot->connected = FALSE;
    slot->dev_type = XINPUT_DEVTYPE_GAMEPAD;
    slot->sub_type = XINPUT_DEVSUBTYPE_GAMEPAD;
    slot->caps_flags = XINPUT_CAPS_FFB_SUPPORTED;
    slot->battery_gamepad.BatteryType = BATTERY_TYPE_WIRED;
    slot->battery_gamepad.BatteryLevel = BATTERY_LEVEL_FULL;
    slot->battery_headset.BatteryType = BATTERY_TYPE_DISCONNECTED;
    slot->battery_headset.BatteryLevel = BATTERY_LEVEL_EMPTY;
}

static BOOL xi_valid_user_index(DWORD dwUserIndex) {
    return dwUserIndex < XUSER_MAX_COUNT;
}

static BOOL xi_valid_battery_type(BYTE t) {
    return t == BATTERY_TYPE_DISCONNECTED ||
           t == BATTERY_TYPE_WIRED ||
           t == BATTERY_TYPE_ALKALINE ||
           t == BATTERY_TYPE_NIMH ||
           t == BATTERY_TYPE_UNKNOWN;
}

static BOOL xi_valid_battery_level(BYTE lvl) {
    return lvl <= BATTERY_LEVEL_FULL;
}

static BOOL xi_valid_dev_subtype(BYTE sub) {
    return (sub <= XINPUT_DEVSUBTYPE_DRUM_KIT) ||
           sub == XINPUT_DEVSUBTYPE_GUITAR_BASS ||
           sub == XINPUT_DEVSUBTYPE_ARCADE_PAD;
}

static void xi_enqueue_keystroke(BYTE user_index, WORD vk, WCHAR ch, WORD flags, BYTE hid) {
    XINPUT_KEYSTROKE *ks;
    if (g_ks_count == XINPUT_KEYSTROKE_QUEUE_CAP) {
        /* Overwrite oldest entry to keep ring buffer bounded. */
        g_ks_head = (g_ks_head + 1u) & XINPUT_KEYSTROKE_QUEUE_MASK;
        g_ks_count--;
    }
    ks = &g_keystrokes[g_ks_tail];
    ks->VirtualKey = vk;
    ks->Unicode = ch;
    ks->Flags = flags;
    ks->UserIndex = user_index;
    ks->HidCode = hid;
    g_ks_tail = (g_ks_tail + 1u) & XINPUT_KEYSTROKE_QUEUE_MASK;
    g_ks_count++;
}

static void xi_bump_packet(XInputSlot *slot) {
    slot->state.dwPacketNumber += 1u;
    if (slot->state.dwPacketNumber == 0u) {
        slot->state.dwPacketNumber = 1u;
    }
}

/* ---- Static scratch buffer & pool management exports ---- */

WASM_EXPORT void *xinput_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD xinput_scratch_size(void) {
    return XINPUT_SCRATCH_SIZE;
}

WASM_EXPORT void xinput_reset_pool(void) {
    for (DWORD i = 0; i < XUSER_MAX_COUNT; i++) {
        xi_init_slot_defaults(&g_slots[i]);
    }
    g_xinput_enabled = TRUE;
    xi_zero(g_keystrokes, sizeof(g_keystrokes));
    g_ks_head = 0u;
    g_ks_tail = 0u;
    g_ks_count = 0u;
}

WASM_EXPORT void xinput_clear_keystrokes(void) {
    xi_zero(g_keystrokes, sizeof(g_keystrokes));
    g_ks_head = 0u;
    g_ks_tail = 0u;
    g_ks_count = 0u;
}

WASM_EXPORT DWORD xinput_keystroke_count(void) {
    return g_ks_count;
}

WASM_EXPORT BOOL xinput_is_enabled(void) {
    return g_xinput_enabled;
}

WASM_EXPORT DWORD xinput_set_connected(DWORD dwUserIndex, BOOL connected) {
    XInputSlot *slot;
    if (!xi_valid_user_index(dwUserIndex)) {
        return ERROR_INVALID_PARAMETER;
    }
    slot = &g_slots[dwUserIndex];
    if (slot->dev_type == 0u) {
        xi_init_slot_defaults(slot);
    }
    slot->connected = connected ? TRUE : FALSE;
    if (!slot->connected) {
        xi_zero(&slot->state.Gamepad, sizeof(slot->state.Gamepad));
        xi_zero(&slot->vibration, sizeof(slot->vibration));
    } else if (slot->state.dwPacketNumber == 0u) {
        slot->state.dwPacketNumber = 1u;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT BOOL xinput_is_connected(DWORD dwUserIndex) {
    if (!xi_valid_user_index(dwUserIndex)) {
        return FALSE;
    }
    return g_slots[dwUserIndex].connected;
}

WASM_EXPORT DWORD xinput_set_device_info(
    DWORD dwUserIndex,
    BYTE  devType,
    BYTE  subType,
    WORD  capsFlags,
    BYTE  gamepadBatteryType,
    BYTE  gamepadBatteryLevel,
    BYTE  headsetBatteryType,
    BYTE  headsetBatteryLevel
) {
    XInputSlot *slot;
    if (!xi_valid_user_index(dwUserIndex)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (devType != XINPUT_DEVTYPE_GAMEPAD || !xi_valid_dev_subtype(subType)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!xi_valid_battery_type(gamepadBatteryType) ||
        !xi_valid_battery_level(gamepadBatteryLevel) ||
        !xi_valid_battery_type(headsetBatteryType) ||
        !xi_valid_battery_level(headsetBatteryLevel)) {
        return ERROR_INVALID_PARAMETER;
    }
    slot = &g_slots[dwUserIndex];
    slot->dev_type = devType;
    slot->sub_type = subType;
    slot->caps_flags = capsFlags;
    slot->battery_gamepad.BatteryType = gamepadBatteryType;
    slot->battery_gamepad.BatteryLevel = gamepadBatteryLevel;
    slot->battery_headset.BatteryType = headsetBatteryType;
    slot->battery_headset.BatteryLevel = headsetBatteryLevel;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD xinput_update_gamepad(DWORD dwUserIndex, const XINPUT_GAMEPAD *pGamepad) {
    XInputSlot *slot;
    if (!xi_valid_user_index(dwUserIndex) || pGamepad == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    slot = &g_slots[dwUserIndex];
    if (slot->dev_type == 0u) {
        xi_init_slot_defaults(slot);
    }
    slot->connected = TRUE;
    if (!xi_gamepad_equal(&slot->state.Gamepad, pGamepad) || slot->state.dwPacketNumber == 0u) {
        xi_copy(&slot->state.Gamepad, pGamepad, sizeof(XINPUT_GAMEPAD));
        xi_bump_packet(slot);
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD xinput_get_packet_number(DWORD dwUserIndex) {
    if (!xi_valid_user_index(dwUserIndex)) {
        return 0u;
    }
    return g_slots[dwUserIndex].state.dwPacketNumber;
}

WASM_EXPORT DWORD xinput_get_vibration(DWORD dwUserIndex, XINPUT_VIBRATION *pVibration) {
    if (!xi_valid_user_index(dwUserIndex) || pVibration == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!g_slots[dwUserIndex].connected) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    xi_copy(pVibration, &g_slots[dwUserIndex].vibration, sizeof(XINPUT_VIBRATION));
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD xinput_push_keystroke(
    DWORD dwUserIndex,
    WORD  virtualKey,
    WCHAR unicodeChar,
    WORD  flags,
    BYTE  hidCode
) {
    if (!xi_valid_user_index(dwUserIndex)) {
        return ERROR_INVALID_PARAMETER;
    }
    if ((flags & (XINPUT_KEYSTROKE_KEYDOWN | XINPUT_KEYSTROKE_KEYUP | XINPUT_KEYSTROKE_REPEAT)) == 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    xi_enqueue_keystroke((BYTE)dwUserIndex, virtualKey, unicodeChar, flags, hidCode);
    return ERROR_SUCCESS;
}

/* Diff two gamepad snapshots and enqueue VK_PAD_* press/release keystrokes. */
WASM_EXPORT DWORD xinput_diff_to_keystrokes(
    DWORD                dwUserIndex,
    const XINPUT_GAMEPAD *pPrev,
    const XINPUT_GAMEPAD *pCurr,
    BYTE                 triggerThreshold
) {
    static const struct {
        WORD mask;
        WORD vk;
    } btn_map[] = {
        { XINPUT_GAMEPAD_A,              VK_PAD_A },
        { XINPUT_GAMEPAD_B,              VK_PAD_B },
        { XINPUT_GAMEPAD_X,              VK_PAD_X },
        { XINPUT_GAMEPAD_Y,              VK_PAD_Y },
        { XINPUT_GAMEPAD_RIGHT_SHOULDER, VK_PAD_RSHOULDER },
        { XINPUT_GAMEPAD_LEFT_SHOULDER,  VK_PAD_LSHOULDER },
        { XINPUT_GAMEPAD_DPAD_UP,        VK_PAD_DPAD_UP },
        { XINPUT_GAMEPAD_DPAD_DOWN,      VK_PAD_DPAD_DOWN },
        { XINPUT_GAMEPAD_DPAD_LEFT,      VK_PAD_DPAD_LEFT },
        { XINPUT_GAMEPAD_DPAD_RIGHT,     VK_PAD_DPAD_RIGHT },
        { XINPUT_GAMEPAD_START,          VK_PAD_START },
        { XINPUT_GAMEPAD_BACK,           VK_PAD_BACK },
        { XINPUT_GAMEPAD_LEFT_THUMB,     VK_PAD_LTHUMB_PRESS },
        { XINPUT_GAMEPAD_RIGHT_THUMB,    VK_PAD_RTHUMB_PRESS },
    };
    DWORD emitted = 0u;
    if (!xi_valid_user_index(dwUserIndex) || pPrev == NULL || pCurr == NULL) {
        return 0u;
    }
    for (size_t i = 0; i < sizeof(btn_map) / sizeof(btn_map[0]); i++) {
        BOOL was = (pPrev->wButtons & btn_map[i].mask) != 0u;
        BOOL now = (pCurr->wButtons & btn_map[i].mask) != 0u;
        if (!was && now) {
            xi_enqueue_keystroke((BYTE)dwUserIndex, btn_map[i].vk, 0u, XINPUT_KEYSTROKE_KEYDOWN, 0u);
            emitted++;
        } else if (was && !now) {
            xi_enqueue_keystroke((BYTE)dwUserIndex, btn_map[i].vk, 0u, XINPUT_KEYSTROKE_KEYUP, 0u);
            emitted++;
        }
    }
    /* Triggers */
    {
        BOOL lt_was = pPrev->bLeftTrigger > triggerThreshold;
        BOOL lt_now = pCurr->bLeftTrigger > triggerThreshold;
        BOOL rt_was = pPrev->bRightTrigger > triggerThreshold;
        BOOL rt_now = pCurr->bRightTrigger > triggerThreshold;
        if (!lt_was && lt_now) {
            xi_enqueue_keystroke((BYTE)dwUserIndex, VK_PAD_LTRIGGER, 0u, XINPUT_KEYSTROKE_KEYDOWN, 0u);
            emitted++;
        } else if (lt_was && !lt_now) {
            xi_enqueue_keystroke((BYTE)dwUserIndex, VK_PAD_LTRIGGER, 0u, XINPUT_KEYSTROKE_KEYUP, 0u);
            emitted++;
        }
        if (!rt_was && rt_now) {
            xi_enqueue_keystroke((BYTE)dwUserIndex, VK_PAD_RTRIGGER, 0u, XINPUT_KEYSTROKE_KEYDOWN, 0u);
            emitted++;
        } else if (rt_was && !rt_now) {
            xi_enqueue_keystroke((BYTE)dwUserIndex, VK_PAD_RTRIGGER, 0u, XINPUT_KEYSTROKE_KEYUP, 0u);
            emitted++;
        }
    }
    return emitted;
}

/* ---- Standard XInput 1.4 API exports ---- */

WASM_EXPORT void XInputEnable(BOOL enable) {
    g_xinput_enabled = enable ? TRUE : FALSE;
    if (!g_xinput_enabled) {
        for (DWORD i = 0; i < XUSER_MAX_COUNT; i++) {
            xi_zero(&g_slots[i].vibration, sizeof(g_slots[i].vibration));
        }
    }
}

WASM_EXPORT DWORD XInputGetState(DWORD dwUserIndex, XINPUT_STATE *pState) {
    XInputSlot *slot;
    if (!xi_valid_user_index(dwUserIndex) || pState == NULL) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    slot = &g_slots[dwUserIndex];
    if (!slot->connected) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    pState->dwPacketNumber = slot->state.dwPacketNumber;
    if (g_xinput_enabled) {
        xi_copy(&pState->Gamepad, &slot->state.Gamepad, sizeof(XINPUT_GAMEPAD));
        pState->Gamepad.wButtons &= (WORD)XINPUT_GAMEPAD_BUTTON_MASK;
    } else {
        xi_zero(&pState->Gamepad, sizeof(XINPUT_GAMEPAD));
    }
    return ERROR_SUCCESS;
}

/* Undocumented ordinal 100 in xinput1_4.dll: preserves XINPUT_GAMEPAD_GUIDE. */
WASM_EXPORT DWORD XInputGetStateEx(DWORD dwUserIndex, XINPUT_STATE *pState) {
    XInputSlot *slot;
    if (!xi_valid_user_index(dwUserIndex) || pState == NULL) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    slot = &g_slots[dwUserIndex];
    if (!slot->connected) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    pState->dwPacketNumber = slot->state.dwPacketNumber;
    if (g_xinput_enabled) {
        xi_copy(&pState->Gamepad, &slot->state.Gamepad, sizeof(XINPUT_GAMEPAD));
        pState->Gamepad.wButtons &= (WORD)XINPUT_GAMEPAD_BUTTON_MASK_EX;
    } else {
        xi_zero(&pState->Gamepad, sizeof(XINPUT_GAMEPAD));
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD XInputSetState(DWORD dwUserIndex, const XINPUT_VIBRATION *pVibration) {
    XInputSlot *slot;
    if (!xi_valid_user_index(dwUserIndex)) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    slot = &g_slots[dwUserIndex];
    if (!slot->connected) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    if (pVibration == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (g_xinput_enabled) {
        xi_copy(&slot->vibration, pVibration, sizeof(XINPUT_VIBRATION));
    } else {
        xi_zero(&slot->vibration, sizeof(slot->vibration));
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD XInputGetCapabilities(
    DWORD               dwUserIndex,
    DWORD               dwFlags,
    XINPUT_CAPABILITIES *pCapabilities
) {
    XInputSlot *slot;
    if (!xi_valid_user_index(dwUserIndex)) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    if (dwFlags != 0u && dwFlags != XINPUT_FLAG_GAMEPAD) {
        return ERROR_INVALID_PARAMETER;
    }
    slot = &g_slots[dwUserIndex];
    if (!slot->connected) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    if (pCapabilities == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (dwFlags == XINPUT_FLAG_GAMEPAD && slot->dev_type != XINPUT_DEVTYPE_GAMEPAD) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    xi_zero(pCapabilities, sizeof(XINPUT_CAPABILITIES));
    pCapabilities->Type = slot->dev_type;
    pCapabilities->SubType = slot->sub_type;
    pCapabilities->Flags = slot->caps_flags;
    pCapabilities->Gamepad.wButtons = (WORD)XINPUT_GAMEPAD_BUTTON_MASK;
    pCapabilities->Gamepad.bLeftTrigger = 0xFFu;
    pCapabilities->Gamepad.bRightTrigger = 0xFFu;
    pCapabilities->Gamepad.sThumbLX = (SHORT)32767;
    pCapabilities->Gamepad.sThumbLY = (SHORT)32767;
    pCapabilities->Gamepad.sThumbRX = (SHORT)32767;
    pCapabilities->Gamepad.sThumbRY = (SHORT)32767;
    pCapabilities->Vibration.wLeftMotorSpeed = 0xFFFFu;
    pCapabilities->Vibration.wRightMotorSpeed = 0xFFFFu;
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD XInputGetBatteryInformation(
    DWORD                      dwUserIndex,
    BYTE                       devType,
    XINPUT_BATTERY_INFORMATION *pBatteryInformation
) {
    XInputSlot *slot;
    if (!xi_valid_user_index(dwUserIndex)) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    if (devType != BATTERY_DEVTYPE_GAMEPAD && devType != BATTERY_DEVTYPE_HEADSET) {
        return ERROR_INVALID_PARAMETER;
    }
    slot = &g_slots[dwUserIndex];
    if (!slot->connected) {
        return ERROR_DEVICE_NOT_CONNECTED;
    }
    if (pBatteryInformation == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (devType == BATTERY_DEVTYPE_GAMEPAD) {
        *pBatteryInformation = slot->battery_gamepad;
    } else {
        *pBatteryInformation = slot->battery_headset;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD XInputGetKeystroke(
    DWORD            dwUserIndex,
    DWORD            dwReserved,
    XINPUT_KEYSTROKE *pKeystroke
) {
    (void)dwReserved;
    if (pKeystroke == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (dwUserIndex != XUSER_INDEX_ANY) {
        if (!xi_valid_user_index(dwUserIndex)) {
            return ERROR_DEVICE_NOT_CONNECTED;
        }
        if (!g_slots[dwUserIndex].connected) {
            return ERROR_DEVICE_NOT_CONNECTED;
        }
    }
    if (g_ks_count == 0u) {
        return ERROR_EMPTY;
    }
    if (dwUserIndex == XUSER_INDEX_ANY) {
        *pKeystroke = g_keystrokes[g_ks_head];
        g_ks_head = (g_ks_head + 1u) & XINPUT_KEYSTROKE_QUEUE_MASK;
        g_ks_count--;
        return ERROR_SUCCESS;
    }
    /* Scan for the oldest keystroke matching dwUserIndex and compact in place. */
    for (uint32_t i = 0; i < g_ks_count; i++) {
        uint32_t idx = (g_ks_head + i) & XINPUT_KEYSTROKE_QUEUE_MASK;
        if (g_keystrokes[idx].UserIndex == (BYTE)dwUserIndex) {
            *pKeystroke = g_keystrokes[idx];
            for (uint32_t j = i; j + 1u < g_ks_count; j++) {
                uint32_t dst = (g_ks_head + j) & XINPUT_KEYSTROKE_QUEUE_MASK;
                uint32_t src = (g_ks_head + j + 1u) & XINPUT_KEYSTROKE_QUEUE_MASK;
                g_keystrokes[dst] = g_keystrokes[src];
            }
            g_ks_tail = (g_ks_tail + XINPUT_KEYSTROKE_QUEUE_CAP - 1u) & XINPUT_KEYSTROKE_QUEUE_MASK;
            g_ks_count--;
            return ERROR_SUCCESS;
        }
    }
    return ERROR_EMPTY;
}

/* ---- Deadzone & threshold math exports ---- */

/* Axial deadzone mapping [-32768..32767] -> [-32767..32767] with zeroed inner band. */
WASM_EXPORT SHORT xinput_apply_axial_deadzone(SHORT value, SHORT deadzone) {
    int32_t v = (int32_t)value;
    int32_t dz = (int32_t)deadzone;
    int32_t mag;
    int32_t scaled;
    if (dz < 0) dz = 0;
    if (dz >= 32767) return 0;
    mag = v < 0 ? -v : v;
    if (mag <= dz) return 0;
    if (mag > 32767) mag = 32767;
    scaled = (int32_t)(((int64_t)(mag - dz) * 32767) / (32767 - dz));
    return v < 0 ? xi_clamp_i16(-scaled) : xi_clamp_i16(scaled);
}

/* Axial deadzone normalized to [-1.0..1.0]. */
WASM_EXPORT float xinput_normalize_axis_axial(SHORT value, SHORT deadzone) {
    double v = (double)value;
    double dz = deadzone > 0 ? (double)deadzone : 0.0;
    double mag = v < 0.0 ? -v : v;
    double norm;
    if (dz >= 32767.0 || mag <= dz) return 0.0f;
    if (mag > 32767.0) mag = 32767.0;
    norm = (mag - dz) / (32767.0 - dz);
    return xi_clamp_unit((float)(v < 0.0 ? -norm : norm));
}

/*
 * Radial (circular) deadzone mapping (sThumbX, sThumbY) -> rescaled SHORT pair.
 * Returns normalized magnitude in [0.0..1.0].
 */
WASM_EXPORT float xinput_apply_radial_deadzone(
    SHORT x,
    SHORT y,
    SHORT deadzone,
    SHORT *outX,
    SHORT *outY
) {
    double fx = (double)x;
    double fy = (double)y;
    double dz = deadzone > 0 ? (double)deadzone : 0.0;
    double mag = xi_sqrt_d(fx * fx + fy * fy);
    double clamped;
    double norm_mag;
    double nx;
    double ny;
    if (dz >= 32767.0 || mag <= dz || mag == 0.0) {
        if (outX != NULL) *outX = 0;
        if (outY != NULL) *outY = 0;
        return 0.0f;
    }
    clamped = mag > 32767.0 ? 32767.0 : mag;
    norm_mag = (clamped - dz) / (32767.0 - dz);
    nx = (fx / mag) * norm_mag;
    ny = (fy / mag) * norm_mag;
    if (outX != NULL) {
        int32_t sx = (int32_t)(nx * 32767.0 + (nx >= 0.0 ? 0.5 : -0.5));
        *outX = xi_clamp_i16(sx);
    }
    if (outY != NULL) {
        int32_t sy = (int32_t)(ny * 32767.0 + (ny >= 0.0 ? 0.5 : -0.5));
        *outY = xi_clamp_i16(sy);
    }
    return (float)(norm_mag > 1.0 ? 1.0 : norm_mag);
}

/* Radial deadzone returning normalized floats in [-1.0..1.0]. */
WASM_EXPORT float xinput_normalize_thumbstick_radial(
    SHORT x,
    SHORT y,
    SHORT deadzone,
    float *outX,
    float *outY
) {
    double fx = (double)x;
    double fy = (double)y;
    double dz = deadzone > 0 ? (double)deadzone : 0.0;
    double mag = xi_sqrt_d(fx * fx + fy * fy);
    double clamped;
    double norm_mag;
    if (dz >= 32767.0 || mag <= dz || mag == 0.0) {
        if (outX != NULL) *outX = 0.0f;
        if (outY != NULL) *outY = 0.0f;
        return 0.0f;
    }
    clamped = mag > 32767.0 ? 32767.0 : mag;
    norm_mag = (clamped - dz) / (32767.0 - dz);
    if (outX != NULL) *outX = xi_clamp_unit((float)((fx / mag) * norm_mag));
    if (outY != NULL) *outY = xi_clamp_unit((float)((fy / mag) * norm_mag));
    return (float)(norm_mag > 1.0 ? 1.0 : norm_mag);
}

/* Trigger threshold mapping [0..255] -> [0..255]. */
WASM_EXPORT BYTE xinput_apply_trigger_deadzone(BYTE value, BYTE threshold) {
    if (threshold >= 255u || value <= threshold) {
        return 0u;
    }
    return (BYTE)(((uint32_t)(value - threshold) * 255u) / (uint32_t)(255u - threshold));
}

/* Trigger threshold mapping [0..255] -> [0.0..1.0]. */
WASM_EXPORT float xinput_normalize_trigger(BYTE value, BYTE threshold) {
    if (threshold >= 255u || value <= threshold) {
        return 0.0f;
    }
    return (float)(value - threshold) / (float)(255u - threshold);
}

/* Apply thumbstick deadzones (radial or axial) and trigger threshold to a full gamepad. */
WASM_EXPORT DWORD xinput_apply_deadzones(
    const XINPUT_GAMEPAD *pRaw,
    XINPUT_GAMEPAD       *pFiltered,
    SHORT                 leftDeadzone,
    SHORT                 rightDeadzone,
    BYTE                  triggerThreshold,
    BOOL                  radialMode
) {
    if (pRaw == NULL || pFiltered == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    pFiltered->wButtons = pRaw->wButtons;
    pFiltered->bLeftTrigger = xinput_apply_trigger_deadzone(pRaw->bLeftTrigger, triggerThreshold);
    pFiltered->bRightTrigger = xinput_apply_trigger_deadzone(pRaw->bRightTrigger, triggerThreshold);
    if (radialMode) {
        (void)xinput_apply_radial_deadzone(
            pRaw->sThumbLX, pRaw->sThumbLY, leftDeadzone,
            &pFiltered->sThumbLX, &pFiltered->sThumbLY
        );
        (void)xinput_apply_radial_deadzone(
            pRaw->sThumbRX, pRaw->sThumbRY, rightDeadzone,
            &pFiltered->sThumbRX, &pFiltered->sThumbRY
        );
    } else {
        pFiltered->sThumbLX = xinput_apply_axial_deadzone(pRaw->sThumbLX, leftDeadzone);
        pFiltered->sThumbLY = xinput_apply_axial_deadzone(pRaw->sThumbLY, leftDeadzone);
        pFiltered->sThumbRX = xinput_apply_axial_deadzone(pRaw->sThumbRX, rightDeadzone);
        pFiltered->sThumbRY = xinput_apply_axial_deadzone(pRaw->sThumbRY, rightDeadzone);
    }
    return ERROR_SUCCESS;
}

/* ---- Struct & parameter validation exports ---- */

WASM_EXPORT DWORD xinput_validate_user_index(DWORD dwUserIndex) {
    return xi_valid_user_index(dwUserIndex) ? ERROR_SUCCESS : ERROR_DEVICE_NOT_CONNECTED;
}

WASM_EXPORT DWORD xinput_validate_vibration(const XINPUT_VIBRATION *pVibration) {
    if (pVibration == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    /* All uint16 motor speeds [0..65535] are valid per xinput.h. */
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD xinput_validate_state(const XINPUT_STATE *pState, BOOL allowGuide) {
    WORD mask;
    if (pState == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    mask = allowGuide ? (WORD)XINPUT_GAMEPAD_BUTTON_MASK_EX : (WORD)XINPUT_GAMEPAD_BUTTON_MASK;
    if ((pState->Gamepad.wButtons & (WORD)(~mask)) != 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD xinput_validate_capabilities(const XINPUT_CAPABILITIES *pCaps) {
    if (pCaps == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pCaps->Type != XINPUT_DEVTYPE_GAMEPAD) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!xi_valid_dev_subtype(pCaps->SubType)) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD xinput_validate_battery(const XINPUT_BATTERY_INFORMATION *pBattery) {
    if (pBattery == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!xi_valid_battery_type(pBattery->BatteryType)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!xi_valid_battery_level(pBattery->BatteryLevel)) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WASM_EXPORT DWORD xinput_validate_keystroke(const XINPUT_KEYSTROKE *pKeystroke) {
    WORD allowed = XINPUT_KEYSTROKE_KEYDOWN | XINPUT_KEYSTROKE_KEYUP | XINPUT_KEYSTROKE_REPEAT;
    if (pKeystroke == NULL) {
        return ERROR_INVALID_PARAMETER;
    }
    if (!xi_valid_user_index(pKeystroke->UserIndex)) {
        return ERROR_INVALID_PARAMETER;
    }
    if (pKeystroke->Flags == 0u || (pKeystroke->Flags & (WORD)(~allowed)) != 0u) {
        return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}
