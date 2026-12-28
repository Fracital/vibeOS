/*
 * NT 5.1 (Windows XP) dinput.dll core DirectInput logic ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - public/sdk/inc/dinput.h:
 *       DI_OK / DI_BUFFEROVERFLOW / DI_NOEFFECT / DIERR_* HRESULT codes,
 *       GUID_SysMouse / GUID_SysKeyboard / GUID_Joystick,
 *       DIK_* scancode definitions, DISCL_*, DIDF_*, DIPH_*, DIPROP_*,
 *       DIGDD_PEEK, DIMOFS_*, DISEQUENCE_COMPARE,
 *       DIMOUSESTATE, DIMOUSESTATE2, DIJOYSTATE, DIJOYSTATE2,
 *       DIDEVICEOBJECTDATA_DX3, DIDEVICEOBJECTDATA
 *   - multimedia/directx/dinput/dx7/dll/dinputi.h:
 *       RANGEDIVISIONS (10000), JOY_POVCENTERED (0xFFFFFFFF)
 *   - multimedia/directx/dinput/dx7/dll/dijoyreg.h:
 *       JOY_POVVAL_FORWARD/BACKWARD/LEFT/RIGHT
 *   - multimedia/directx/dinput/dx7/dll/dical.c:
 *       CCal_MulDiv, CookAxisPOV, CCal_CookRange, CCal_RecalcRange
 *   - multimedia/directx/dinput/dx7/dll/didev.c:
 *       CDIDev_SetCooperativeLevel validation, Acquire/Unacquire state machine,
 *       data format and buffer size rules
 *   - multimedia/directx/dinput/dx7/dll/diem.c:
 *       CEm_NextSequence (skipping 0), CEm_BufferEvent circular ring queue
 *       with overwrite-oldest overflow semantics
 *   - multimedia/directx/dinput/dx7/dll/diemk.c:
 *       Keyboard hook event encoding (0x80 down / 0x00 up)
 *
 * Zero imports, static pools, no libc, plain ASCII only.
 * Any 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Win32 / DirectInput base types ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef uint32_t HWND_ID;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

/* ---- dinput.h HRESULT / DIERR_* codes ---- */

#define S_OK                           ((HRESULT)0x00000000u)
#define S_FALSE                        ((HRESULT)0x00000001u)
#define E_FAIL                         ((HRESULT)0x80004005u)
#define E_INVALIDARG                   ((HRESULT)0x80070057u)
#define E_OUTOFMEMORY                  ((HRESULT)0x8007000Eu)
#define E_NOTIMPL                      ((HRESULT)0x80004001u)
#define E_ACCESSDENIED                 ((HRESULT)0x80070005u)

#define MAKE_WIN32_HRESULT(code)       ((HRESULT)(0x80070000u | ((uint32_t)(code) & 0xFFFFu)))

#define DI_OK                          S_OK
#define DI_NOTATTACHED                 S_FALSE
#define DI_BUFFEROVERFLOW              S_FALSE
#define DI_PROPNOEFFECT                S_FALSE
#define DI_NOEFFECT                    S_FALSE
#define DI_POLLEDDEVICE                ((HRESULT)0x00000002u)

#define DIERR_OLDDIRECTINPUTVERSION    MAKE_WIN32_HRESULT(1150u) /* ERROR_OLD_WIN_VERSION */
#define DIERR_NOTFOUND                 MAKE_WIN32_HRESULT(2u)    /* ERROR_FILE_NOT_FOUND */
#define DIERR_OBJECTNOTFOUND           MAKE_WIN32_HRESULT(2u)    /* ERROR_FILE_NOT_FOUND */
#define DIERR_INVALIDPARAM             E_INVALIDARG
#define DIERR_GENERIC                  E_FAIL
#define DIERR_OUTOFMEMORY              E_OUTOFMEMORY
#define DIERR_UNSUPPORTED              E_NOTIMPL
#define DIERR_NOTINITIALIZED           MAKE_WIN32_HRESULT(21u)   /* ERROR_NOT_READY */
#define DIERR_ALREADYINITIALIZED       MAKE_WIN32_HRESULT(1247u) /* ERROR_ALREADY_INITIALIZED */
#define DIERR_OTHERAPPHASPRIO          E_ACCESSDENIED
#define DIERR_INPUTLOST                MAKE_WIN32_HRESULT(30u)   /* ERROR_READ_FAULT */
#define DIERR_ACQUIRED                 MAKE_WIN32_HRESULT(170u)  /* ERROR_BUSY */
#define DIERR_NOTACQUIRED              MAKE_WIN32_HRESULT(12u)   /* ERROR_INVALID_ACCESS */
#define DIERR_READONLY                 E_ACCESSDENIED
#define DIERR_HANDLEEXISTS             E_ACCESSDENIED
#define DIERR_NOTBUFFERED              ((HRESULT)0x80040207u)
#define DIERR_DEVICEFULL               ((HRESULT)0x80040201u)
#define DIERR_MOREDATA                 ((HRESULT)0x80040202u)

/* ---- Cooperative level and flags (dinput.h) ---- */

#define DISCL_EXCLUSIVE                0x00000001u
#define DISCL_NONEXCLUSIVE             0x00000002u
#define DISCL_FOREGROUND               0x00000004u
#define DISCL_BACKGROUND               0x00000008u
#define DISCL_NOWINKEY                 0x00000010u

#define DIDF_ABSAXIS                   0x00000001u
#define DIDF_RELAXIS                   0x00000002u

#define DIGDD_PEEK                     0x00000001u

/* ---- Device type and data format IDs ---- */

#define DI_DEVTYPE_NONE                0u
#define DI_DEVTYPE_MOUSE               2u /* DIDEVTYPE_MOUSE */
#define DI_DEVTYPE_KEYBOARD            3u /* DIDEVTYPE_KEYBOARD */
#define DI_DEVTYPE_JOYSTICK            4u /* DIDEVTYPE_JOYSTICK */

#define DI_FMT_NONE                    0u
#define DI_FMT_KEYBOARD                1u
#define DI_FMT_MOUSE                   2u
#define DI_FMT_MOUSE2                  3u
#define DI_FMT_JOYSTICK                4u
#define DI_FMT_JOYSTICK2               5u

/* ---- Calibration constants (dinputi.h / dijoyreg.h) ---- */

#define RANGEDIVISIONS                 10000u

#define JOY_POV_NUMDIRS                4u
#define JOY_POVVAL_FORWARD             0u
#define JOY_POVVAL_BACKWARD            1u
#define JOY_POVVAL_LEFT                2u
#define JOY_POVVAL_RIGHT               3u

#define JOY_POVCENTERED                0xFFFFFFFFu
#define JOY_POVFORWARD                 0u
#define JOY_POVRIGHT                   9000u
#define JOY_POVBACKWARD                18000u
#define JOY_POVLEFT                    27000u

/* ---- DIK_* scancodes (dinput.h) ---- */

#define DIK_ESCAPE          0x01u
#define DIK_1               0x02u
#define DIK_2               0x03u
#define DIK_3               0x04u
#define DIK_4               0x05u
#define DIK_5               0x06u
#define DIK_6               0x07u
#define DIK_7               0x08u
#define DIK_8               0x09u
#define DIK_9               0x0Au
#define DIK_0               0x0Bu
#define DIK_MINUS           0x0Cu
#define DIK_EQUALS          0x0Du
#define DIK_BACK            0x0Eu
#define DIK_TAB             0x0Fu
#define DIK_Q               0x10u
#define DIK_W               0x11u
#define DIK_E               0x12u
#define DIK_R               0x13u
#define DIK_T               0x14u
#define DIK_Y               0x15u
#define DIK_U               0x16u
#define DIK_I               0x17u
#define DIK_O               0x18u
#define DIK_P               0x19u
#define DIK_LBRACKET        0x1Au
#define DIK_RBRACKET        0x1Bu
#define DIK_RETURN          0x1Cu
#define DIK_LCONTROL        0x1Du
#define DIK_A               0x1Eu
#define DIK_S               0x1Fu
#define DIK_D               0x20u
#define DIK_F               0x21u
#define DIK_G               0x22u
#define DIK_H               0x23u
#define DIK_J               0x24u
#define DIK_K               0x25u
#define DIK_L               0x26u
#define DIK_SEMICOLON       0x27u
#define DIK_APOSTROPHE      0x28u
#define DIK_GRAVE           0x29u
#define DIK_LSHIFT          0x2Au
#define DIK_BACKSLASH       0x2Bu
#define DIK_Z               0x2Cu
#define DIK_X               0x2Du
#define DIK_C               0x2Eu
#define DIK_V               0x2Fu
#define DIK_B               0x30u
#define DIK_N               0x31u
#define DIK_M               0x32u
#define DIK_COMMA           0x33u
#define DIK_PERIOD          0x34u
#define DIK_SLASH           0x35u
#define DIK_RSHIFT          0x36u
#define DIK_MULTIPLY        0x37u
#define DIK_LMENU           0x38u
#define DIK_SPACE           0x39u
#define DIK_CAPITAL         0x3Au
#define DIK_F1              0x3Bu
#define DIK_F2              0x3Cu
#define DIK_F3              0x3Du
#define DIK_F4              0x3Eu
#define DIK_F5              0x3Fu
#define DIK_F6              0x40u
#define DIK_F7              0x41u
#define DIK_F8              0x42u
#define DIK_F9              0x43u
#define DIK_F10             0x44u
#define DIK_NUMLOCK         0x45u
#define DIK_SCROLL          0x46u
#define DIK_NUMPAD7         0x47u
#define DIK_NUMPAD8         0x48u
#define DIK_NUMPAD9         0x49u
#define DIK_SUBTRACT        0x4Au
#define DIK_NUMPAD4         0x4Bu
#define DIK_NUMPAD5         0x4Cu
#define DIK_NUMPAD6         0x4Du
#define DIK_ADD             0x4Eu
#define DIK_NUMPAD1         0x4Fu
#define DIK_NUMPAD2         0x50u
#define DIK_NUMPAD3         0x51u
#define DIK_NUMPAD0         0x52u
#define DIK_DECIMAL         0x53u
#define DIK_OEM_102         0x56u
#define DIK_F11             0x57u
#define DIK_F12             0x58u
#define DIK_F13             0x64u
#define DIK_F14             0x65u
#define DIK_F15             0x66u
#define DIK_NUMPADEQUALS    0x8Du
#define DIK_NUMPADENTER     0x9Cu
#define DIK_RCONTROL        0x9Du
#define DIK_DIVIDE          0xB5u
#define DIK_SYSRQ           0xB7u
#define DIK_RMENU           0xB8u
#define DIK_PAUSE           0xC5u
#define DIK_HOME            0xC7u
#define DIK_UP              0xC8u
#define DIK_PRIOR           0xC9u
#define DIK_LEFT            0xCBu
#define DIK_RIGHT           0xCDu
#define DIK_END             0xCFu
#define DIK_DOWN            0xD0u
#define DIK_NEXT            0xD1u
#define DIK_INSERT          0xD2u
#define DIK_DELETE          0xD3u
#define DIK_LWIN            0xDBu
#define DIK_RWIN            0xDCu
#define DIK_APPS            0xDDu

/* ---- Win32 VK_* constants used for mapping ---- */

#define VK_BACK             0x08u
#define VK_TAB              0x09u
#define VK_RETURN           0x0Du
#define VK_SHIFT            0x10u
#define VK_CONTROL          0x11u
#define VK_MENU             0x12u
#define VK_PAUSE            0x13u
#define VK_CAPITAL          0x14u
#define VK_ESCAPE           0x1Bu
#define VK_SPACE            0x20u
#define VK_PRIOR            0x21u
#define VK_NEXT             0x22u
#define VK_END              0x23u
#define VK_HOME             0x24u
#define VK_LEFT             0x25u
#define VK_UP               0x26u
#define VK_RIGHT            0x27u
#define VK_DOWN             0x28u
#define VK_SNAPSHOT         0x2Cu
#define VK_INSERT           0x2Du
#define VK_DELETE           0x2Eu
#define VK_LWIN             0x5Bu
#define VK_RWIN             0x5Cu
#define VK_APPS             0x5Du
#define VK_NUMPAD0          0x60u
#define VK_NUMPAD1          0x61u
#define VK_NUMPAD2          0x62u
#define VK_NUMPAD3          0x63u
#define VK_NUMPAD4          0x64u
#define VK_NUMPAD5          0x65u
#define VK_NUMPAD6          0x66u
#define VK_NUMPAD7          0x67u
#define VK_NUMPAD8          0x68u
#define VK_NUMPAD9          0x69u
#define VK_MULTIPLY         0x6Au
#define VK_ADD              0x6Bu
#define VK_SUBTRACT         0x6Du
#define VK_DECIMAL          0x6Eu
#define VK_DIVIDE           0x6Fu
#define VK_F1               0x70u
#define VK_F2               0x71u
#define VK_F3               0x72u
#define VK_F4               0x73u
#define VK_F5               0x74u
#define VK_F6               0x75u
#define VK_F7               0x76u
#define VK_F8               0x77u
#define VK_F9               0x78u
#define VK_F10              0x79u
#define VK_F11              0x7Au
#define VK_F12              0x7Bu
#define VK_NUMLOCK          0x90u
#define VK_SCROLL           0x91u
#define VK_LSHIFT           0xA0u
#define VK_RSHIFT           0xA1u
#define VK_LCONTROL         0xA2u
#define VK_RCONTROL         0xA3u
#define VK_LMENU            0xA4u
#define VK_RMENU            0xA5u
#define VK_OEM_1            0xBAu /* ;: */
#define VK_OEM_PLUS         0xBBu /* =+ */
#define VK_OEM_COMMA        0xBCu /* ,< */
#define VK_OEM_MINUS        0xBDu /* -_ */
#define VK_OEM_PERIOD       0xBEu /* .> */
#define VK_OEM_2            0xBFu /* /? */
#define VK_OEM_3            0xC0u /* `~ */
#define VK_OEM_4            0xDBu /* [{ */
#define VK_OEM_5            0xDCu /* \| */
#define VK_OEM_6            0xDDu /* ]} */
#define VK_OEM_7            0xDEu /* '" */
#define VK_OEM_102          0xE2u /* <> \| */

/* ---- DirectInput state structs (exact dinput.h layouts) ---- */

typedef struct {
    LONG lX;
    LONG lY;
    LONG lZ;
    BYTE rgbButtons[4];
} DIMOUSESTATE;

typedef struct {
    LONG lX;
    LONG lY;
    LONG lZ;
    BYTE rgbButtons[8];
} DIMOUSESTATE2;

#define DIMOFS_X       0u
#define DIMOFS_Y       4u
#define DIMOFS_Z       8u
#define DIMOFS_BUTTON0 12u

typedef struct {
    LONG  lX;
    LONG  lY;
    LONG  lZ;
    LONG  lRx;
    LONG  lRy;
    LONG  lRz;
    LONG  rglSlider[2];
    DWORD rgdwPOV[4];
    BYTE  rgbButtons[32];
} DIJOYSTATE;

typedef struct {
    LONG  lX;
    LONG  lY;
    LONG  lZ;
    LONG  lRx;
    LONG  lRy;
    LONG  lRz;
    LONG  rglSlider[2];
    DWORD rgdwPOV[4];
    BYTE  rgbButtons[128];
    LONG  lVX;
    LONG  lVY;
    LONG  lVZ;
    LONG  lVRx;
    LONG  lVRy;
    LONG  lVRz;
    LONG  rglVSlider[2];
    LONG  lAX;
    LONG  lAY;
    LONG  lAZ;
    LONG  lARx;
    LONG  lARy;
    LONG  lARz;
    LONG  rglASlider[2];
    LONG  lFX;
    LONG  lFY;
    LONG  lFZ;
    LONG  lFRx;
    LONG  lFRy;
    LONG  lFRz;
    LONG  rglFSlider[2];
} DIJOYSTATE2;

typedef struct {
    DWORD dwOfs;
    DWORD dwData;
    DWORD dwTimeStamp;
    DWORD dwSequence;
} DIDEVICEOBJECTDATA_DX7;

typedef struct {
    DWORD dwOfs;
    DWORD dwData;
    DWORD dwTimeStamp;
    DWORD dwSequence;
    DWORD uAppData;
} DIDEVICEOBJECTDATA_DX8;

#define DIJOFS_X           0u
#define DIJOFS_Y           4u
#define DIJOFS_Z           8u
#define DIJOFS_RX          12u
#define DIJOFS_RY          16u
#define DIJOFS_RZ          20u
#define DIJOFS_SLIDER0     24u
#define DIJOFS_SLIDER1     28u
#define DIJOFS_POV0        32u
#define DIJOFS_BUTTON0     48u

/* ---- Calibration structures (dical.c) ---- */

typedef struct {
    LONG  x;
    DWORD dx;
    LONG  y;
    DWORD dy;
} JOYRAMP;

typedef struct {
    BOOL  fRaw;
    BOOL  fPolledPOV;
    DWORD dwDz;
    DWORD dwSat;
    LONG  lMin;
    LONG  lMax;
    LONG  lC;
    LONG  lPmin;
    LONG  lPmax;
    LONG  lPc;
    JOYRAMP rmpLow;
    JOYRAMP rmpHigh;
    LONG  lMinPOV[JOY_POV_NUMDIRS];
    LONG  lMaxPOV[JOY_POV_NUMDIRS];
} JOYRANGECONVERT;

/* ---- Standard DirectInput GUIDs (dinput.h, little-endian 16 bytes) ---- */

static const BYTE g_guid_sys_mouse[16] = {
    0x60, 0x2B, 0x1D, 0x6F, 0xA0, 0xD5, 0xCF, 0x11,
    0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00
};

static const BYTE g_guid_sys_keyboard[16] = {
    0x61, 0x2B, 0x1D, 0x6F, 0xA0, 0xD5, 0xCF, 0x11,
    0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00
};

static const BYTE g_guid_joystick[16] = {
    0x70, 0x2B, 0x1D, 0x6F, 0xA0, 0xD5, 0xCF, 0x11,
    0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00
};

static const BYTE g_guid_sys_mouse_em[16] = {
    0x80, 0x2B, 0x1D, 0x6F, 0xA0, 0xD5, 0xCF, 0x11,
    0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00
};

static const BYTE g_guid_sys_mouse_em2[16] = {
    0x81, 0x2B, 0x1D, 0x6F, 0xA0, 0xD5, 0xCF, 0x11,
    0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00
};

static const BYTE g_guid_sys_keyboard_em[16] = {
    0x82, 0x2B, 0x1D, 0x6F, 0xA0, 0xD5, 0xCF, 0x11,
    0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00
};

static const BYTE g_guid_sys_keyboard_em2[16] = {
    0x83, 0x2B, 0x1D, 0x6F, 0xA0, 0xD5, 0xCF, 0x11,
    0xBF, 0xC7, 0x44, 0x45, 0x53, 0x54, 0x00, 0x00
};

/* ---- Device pool ---- */

#define DI_MAX_DEVICES     16
#define DI_MAX_BUFFER_SIZE 256
#define DI_JOY_AXES        8
#define DI_KBD_KEYS        256
#define DI_MOUSE_BUTTONS   8
#define DI_JOY_BUTTONS     128
#define DI_JOY_POVS        4
#define DI_SCRATCH_SIZE    1024

typedef struct {
    BOOL    in_use;
    DWORD   dev_type;
    DWORD   data_format;
    HWND_ID hwnd;
    DWORD   coop_level;
    DWORD   axis_mode;
    BOOL    acquired;
    BOOL    input_lost;
    DWORD   buffer_size;
    DWORD   buf_head;
    DWORD   buf_tail;
    BOOL    buf_overflow;
    DIDEVICEOBJECTDATA_DX7 ring[DI_MAX_BUFFER_SIZE];

    /* Device snapshots */
    BYTE    kbd_state[DI_KBD_KEYS];

    LONG    mouse_x;
    LONG    mouse_y;
    LONG    mouse_z;
    LONG    mouse_rel_x;
    LONG    mouse_rel_y;
    LONG    mouse_rel_z;
    BYTE    mouse_buttons[DI_MOUSE_BUTTONS];

    LONG    joy_raw_axes[DI_JOY_AXES];
    LONG    joy_cooked_axes[DI_JOY_AXES];
    DWORD   joy_pov[DI_JOY_POVS];
    BYTE    joy_buttons[DI_JOY_BUTTONS];
    JOYRANGECONVERT joy_cal[DI_JOY_AXES];
} DI_DEVICE;

static DI_DEVICE g_devices[DI_MAX_DEVICES];
static DWORD g_sequence = 0;
static HWND_ID g_foreground_hwnd = 0;
static BYTE g_scratch[DI_SCRATCH_SIZE];

/* ---- Freestanding memory helpers ---- */

static void di_memzero(void *dst, uint32_t n) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0; i < n; i++) {
        p[i] = 0;
    }
}

static void di_memcpy(void *dst, const void *src, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0; i < n; i++) {
        d[i] = s[i];
    }
}

static BOOL di_guid_equal(const BYTE *a, const BYTE *b) {
    uint32_t i;
    for (i = 0; i < 16u; i++) {
        if (a[i] != b[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static uint32_t di_strlen(const char *s) {
    uint32_t n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

/* ---- Calibration math (ported from dx7/dll/dical.c) ---- */

static DWORD di_mul_div_u32(DWORD a, DWORD b, DWORD c) {
    if (c == 0u) {
        return 0u;
    }
    uint64_t prod = (uint64_t)a * (uint64_t)b;
    return (DWORD)(prod / (uint64_t)c);
}

WASM_EXPORT
DWORD di_mul_div(DWORD a, DWORD b, DWORD c) {
    return di_mul_div_u32(a, b, c);
}

static LONG ccal_midpoint(LONG l_min, LONG l_max) {
    int64_t sum = (int64_t)l_min + (int64_t)l_max;
    return (LONG)(sum / 2);
}

static void ccal_recalc_range(JOYRANGECONVERT *cal) {
    DWORD dw_sat = (cal->dwSat > cal->dwDz) ? cal->dwSat : cal->dwDz;
    DWORD p_lo_span = (cal->lPc > cal->lPmin) ? (DWORD)((int64_t)cal->lPc - (int64_t)cal->lPmin) : 0u;
    DWORD p_hi_span = (cal->lPmax > cal->lPc) ? (DWORD)((int64_t)cal->lPmax - (int64_t)cal->lPc) : 0u;
    DWORD dx;

    if (cal->dwDz > RANGEDIVISIONS) {
        cal->dwDz = RANGEDIVISIONS;
    }
    if (dw_sat > RANGEDIVISIONS) {
        dw_sat = RANGEDIVISIONS;
    }

    /* Low ramp: Smin (bottom of saturation) to Dmin (bottom of dead zone) */
    dx = di_mul_div_u32(p_lo_span, dw_sat, RANGEDIVISIONS);
    cal->rmpLow.x = cal->lPc - (LONG)dx;

    dx = di_mul_div_u32(p_lo_span, cal->dwDz, RANGEDIVISIONS);
    cal->rmpLow.dx = (DWORD)((int64_t)(cal->lPc - (LONG)dx) - (int64_t)cal->rmpLow.x);

    cal->rmpLow.y = cal->lMin;
    cal->rmpLow.dy = (cal->lC >= cal->lMin) ? (DWORD)((int64_t)cal->lC - (int64_t)cal->lMin) : 0u;

    /* High ramp: Dmax (top of dead zone) to Smax (top of saturation) */
    dx = di_mul_div_u32(p_hi_span, cal->dwDz, RANGEDIVISIONS);
    if (p_hi_span > 1u) {
        cal->rmpHigh.x = cal->lPc + (LONG)dx + 1;
    } else {
        cal->rmpHigh.x = cal->lPc + (LONG)dx;
    }

    dx = di_mul_div_u32(p_hi_span, dw_sat, RANGEDIVISIONS);
    {
        int64_t hi_dx = (int64_t)(cal->lPc + (LONG)dx) - (int64_t)cal->rmpHigh.x;
        cal->rmpHigh.dx = (hi_dx > 0) ? (DWORD)hi_dx : 0u;
    }

    if (cal->lMax > cal->lC && p_hi_span > 1u) {
        cal->rmpHigh.y = cal->lC + 1;
    } else {
        cal->rmpHigh.y = cal->lC;
    }
    cal->rmpHigh.dy = (cal->lMax >= cal->rmpHigh.y) ? (DWORD)((int64_t)cal->lMax - (int64_t)cal->rmpHigh.y) : 0u;
}

static LONG ccal_cook_pov(const JOYRANGECONVERT *cal, LONG raw) {
    if (raw > cal->lMinPOV[JOY_POVVAL_FORWARD] && raw < cal->lMaxPOV[JOY_POVVAL_FORWARD]) {
        return (LONG)JOY_POVFORWARD;
    }
    if (raw > cal->lMinPOV[JOY_POVVAL_BACKWARD] && raw < cal->lMaxPOV[JOY_POVVAL_BACKWARD]) {
        return (LONG)JOY_POVBACKWARD;
    }
    if (raw > cal->lMinPOV[JOY_POVVAL_LEFT] && raw < cal->lMaxPOV[JOY_POVVAL_LEFT]) {
        return (LONG)JOY_POVLEFT;
    }
    if (raw > cal->lMinPOV[JOY_POVVAL_RIGHT] && raw < cal->lMaxPOV[JOY_POVVAL_RIGHT]) {
        return (LONG)JOY_POVRIGHT;
    }
    return (LONG)JOY_POVCENTERED;
}

static LONG ccal_cook_range(const JOYRANGECONVERT *cal, LONG raw) {
    const JOYRAMP *rmp;
    LONG rc;
    int64_t delta;

    if (cal->fRaw) {
        return raw;
    }
    if (cal->fPolledPOV) {
        return ccal_cook_pov(cal, raw);
    }

    if (raw < cal->rmpHigh.x) {
        rmp = &cal->rmpLow;
    } else {
        rmp = &cal->rmpHigh;
    }

    if (raw <= rmp->x) {
        rc = 0;
    } else {
        delta = (int64_t)raw - (int64_t)rmp->x;
        if ((uint64_t)delta < (uint64_t)rmp->dx) {
            rc = (LONG)di_mul_div_u32((DWORD)delta, rmp->dy, rmp->dx);
        } else {
            rc = (LONG)rmp->dy;
        }
    }
    rc += rmp->y;
    return rc;
}

static void ccal_init_default(JOYRANGECONVERT *cal) {
    di_memzero(cal, (uint32_t)sizeof(*cal));
    cal->fRaw = FALSE;
    cal->fPolledPOV = FALSE;
    cal->dwDz = 0u;
    cal->dwSat = RANGEDIVISIONS;
    cal->lMin = 0;
    cal->lMax = 65535;
    cal->lC = ccal_midpoint(cal->lMin, cal->lMax);
    cal->lPmin = 0;
    cal->lPmax = 65535;
    cal->lPc = ccal_midpoint(cal->lPmin, cal->lPmax);
    ccal_recalc_range(cal);
}

WASM_EXPORT
LONG di_cook_axis_value(
    LONG raw,
    LONG p_min,
    LONG p_max,
    LONG p_center,
    LONG l_min,
    LONG l_max,
    DWORD dz,
    DWORD sat,
    BOOL raw_mode
) {
    JOYRANGECONVERT cal;
    di_memzero(&cal, (uint32_t)sizeof(cal));
    if (p_max < p_min || l_max < l_min) {
        return raw;
    }
    if (p_center < p_min) {
        p_center = p_min;
    }
    if (p_center > p_max) {
        p_center = p_max;
    }
    cal.fRaw = raw_mode ? TRUE : FALSE;
    cal.dwDz = (dz > RANGEDIVISIONS) ? RANGEDIVISIONS : dz;
    cal.dwSat = (sat > RANGEDIVISIONS) ? RANGEDIVISIONS : sat;
    cal.lMin = l_min;
    cal.lMax = l_max;
    cal.lC = ccal_midpoint(l_min, l_max);
    cal.lPmin = p_min;
    cal.lPmax = p_max;
    cal.lPc = p_center;
    ccal_recalc_range(&cal);
    return ccal_cook_range(&cal, raw);
}

WASM_EXPORT
LONG di_cook_pov(
    LONG raw,
    LONG fwd_min, LONG fwd_max,
    LONG back_min, LONG back_max,
    LONG left_min, LONG left_max,
    LONG right_min, LONG right_max
) {
    JOYRANGECONVERT cal;
    di_memzero(&cal, (uint32_t)sizeof(cal));
    cal.fPolledPOV = TRUE;
    cal.lMinPOV[JOY_POVVAL_FORWARD] = fwd_min;
    cal.lMaxPOV[JOY_POVVAL_FORWARD] = fwd_max;
    cal.lMinPOV[JOY_POVVAL_BACKWARD] = back_min;
    cal.lMaxPOV[JOY_POVVAL_BACKWARD] = back_max;
    cal.lMinPOV[JOY_POVVAL_LEFT] = left_min;
    cal.lMaxPOV[JOY_POVVAL_LEFT] = left_max;
    cal.lMinPOV[JOY_POVVAL_RIGHT] = right_min;
    cal.lMaxPOV[JOY_POVVAL_RIGHT] = right_max;
    return ccal_cook_pov(&cal, raw);
}

/* ---- Global sequence counter (diem.c CEm_NextSequence) ---- */

WASM_EXPORT
DWORD di_next_sequence(void) {
    g_sequence++;
    if (g_sequence == 0u) {
        g_sequence++;
    }
    return g_sequence;
}

WASM_EXPORT
LONG di_sequence_compare(DWORD seq1, DWORD seq2) {
    return (LONG)(seq1 - seq2);
}

/* ---- Device handle validation helpers ---- */

static DI_DEVICE *di_get_dev(int32_t handle) {
    if (handle < 0 || handle >= DI_MAX_DEVICES) {
        return NULL;
    }
    if (!g_devices[handle].in_use) {
        return NULL;
    }
    return &g_devices[handle];
}

/* ---- Circular DIDEVICEOBJECTDATA ring buffer (diem.c CEm_BufferEvent) ---- */

static DWORD di_ring_capacity(const DI_DEVICE *dev) {
    if (dev->buffer_size == 0u) {
        return 0u;
    }
    if (dev->buffer_size >= DI_MAX_BUFFER_SIZE) {
        return DI_MAX_BUFFER_SIZE;
    }
    return dev->buffer_size + 1u;
}

static void di_ring_push(DI_DEVICE *dev, DWORD dw_ofs, DWORD dw_data, DWORD timestamp_ms) {
    DWORD cap = di_ring_capacity(dev);
    DWORD next_head;

    if (cap <= 1u) {
        return;
    }

    dev->ring[dev->buf_head].dwOfs = dw_ofs;
    dev->ring[dev->buf_head].dwData = dw_data;
    dev->ring[dev->buf_head].dwTimeStamp = timestamp_ms;
    dev->ring[dev->buf_head].dwSequence = di_next_sequence();

    next_head = dev->buf_head + 1u;
    if (next_head >= cap) {
        next_head = 0u;
    }
    dev->buf_head = next_head;

    if (next_head == dev->buf_tail) {
        dev->buf_tail++;
        if (dev->buf_tail >= cap) {
            dev->buf_tail = 0u;
        }
        dev->buf_overflow = TRUE;
    }
}

static DWORD di_ring_count(const DI_DEVICE *dev) {
    DWORD cap = di_ring_capacity(dev);
    if (cap <= 1u) {
        return 0u;
    }
    if (dev->buf_head >= dev->buf_tail) {
        return dev->buf_head - dev->buf_tail;
    }
    return cap - dev->buf_tail + dev->buf_head;
}

/* ---- Scratch buffer accessors ---- */

WASM_EXPORT
BYTE *di_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT
DWORD di_get_scratch_size(void) {
    return DI_SCRATCH_SIZE;
}

/* ---- Lifecycle and GUID matching ---- */

WASM_EXPORT
void di_reset_all(void) {
    di_memzero(g_devices, (uint32_t)sizeof(g_devices));
    di_memzero(g_scratch, (uint32_t)sizeof(g_scratch));
    g_sequence = 0u;
    g_foreground_hwnd = 0u;
}

WASM_EXPORT
DWORD di_match_device_guid(const BYTE *guid_bytes) {
    if (guid_bytes == NULL) {
        return DI_DEVTYPE_NONE;
    }
    if (di_guid_equal(guid_bytes, g_guid_sys_mouse) ||
        di_guid_equal(guid_bytes, g_guid_sys_mouse_em) ||
        di_guid_equal(guid_bytes, g_guid_sys_mouse_em2)) {
        return DI_DEVTYPE_MOUSE;
    }
    if (di_guid_equal(guid_bytes, g_guid_sys_keyboard) ||
        di_guid_equal(guid_bytes, g_guid_sys_keyboard_em) ||
        di_guid_equal(guid_bytes, g_guid_sys_keyboard_em2)) {
        return DI_DEVTYPE_KEYBOARD;
    }
    if (di_guid_equal(guid_bytes, g_guid_joystick)) {
        return DI_DEVTYPE_JOYSTICK;
    }
    return DI_DEVTYPE_NONE;
}

WASM_EXPORT
HRESULT di_get_device_guid(DWORD dev_type, BYTE *out_guid) {
    if (out_guid == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev_type == DI_DEVTYPE_MOUSE) {
        di_memcpy(out_guid, g_guid_sys_mouse, 16u);
        return DI_OK;
    }
    if (dev_type == DI_DEVTYPE_KEYBOARD) {
        di_memcpy(out_guid, g_guid_sys_keyboard, 16u);
        return DI_OK;
    }
    if (dev_type == DI_DEVTYPE_JOYSTICK) {
        di_memcpy(out_guid, g_guid_joystick, 16u);
        return DI_OK;
    }
    return DIERR_NOTFOUND;
}

WASM_EXPORT
int32_t di_create_device(DWORD dev_type) {
    int32_t i;
    if (dev_type != DI_DEVTYPE_MOUSE &&
        dev_type != DI_DEVTYPE_KEYBOARD &&
        dev_type != DI_DEVTYPE_JOYSTICK) {
        return DIERR_NOTFOUND;
    }
    for (i = 0; i < DI_MAX_DEVICES; i++) {
        if (!g_devices[i].in_use) {
            DI_DEVICE *dev = &g_devices[i];
            int32_t a;
            di_memzero(dev, (uint32_t)sizeof(*dev));
            dev->in_use = TRUE;
            dev->dev_type = dev_type;
            dev->data_format = DI_FMT_NONE;
            dev->coop_level = DISCL_NONEXCLUSIVE | DISCL_BACKGROUND;
            dev->axis_mode = (dev_type == DI_DEVTYPE_MOUSE) ? DIDF_RELAXIS : DIDF_ABSAXIS;
            dev->buffer_size = 0u;
            for (a = 0; a < DI_JOY_POVS; a++) {
                dev->joy_pov[a] = JOY_POVCENTERED;
            }
            for (a = 0; a < DI_JOY_AXES; a++) {
                ccal_init_default(&dev->joy_cal[a]);
                dev->joy_raw_axes[a] = dev->joy_cal[a].lPc;
                dev->joy_cooked_axes[a] = ccal_cook_range(&dev->joy_cal[a], dev->joy_raw_axes[a]);
            }
            return i;
        }
    }
    return DIERR_OUTOFMEMORY;
}

WASM_EXPORT
int32_t di_create_device_by_guid(const BYTE *guid_bytes) {
    DWORD dev_type = di_match_device_guid(guid_bytes);
    if (dev_type == DI_DEVTYPE_NONE) {
        return DIERR_NOTFOUND;
    }
    return di_create_device(dev_type);
}

WASM_EXPORT
HRESULT di_destroy_device(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    di_memzero(dev, (uint32_t)sizeof(*dev));
    return DI_OK;
}

WASM_EXPORT
DWORD di_get_device_count(void) {
    DWORD count = 0u;
    int32_t i;
    for (i = 0; i < DI_MAX_DEVICES; i++) {
        if (g_devices[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
DWORD di_get_device_type(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    return (dev != NULL) ? dev->dev_type : DI_DEVTYPE_NONE;
}

WASM_EXPORT
BOOL di_is_acquired(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    return (dev != NULL) ? dev->acquired : FALSE;
}

WASM_EXPORT
DWORD di_get_coop_level(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    return (dev != NULL) ? dev->coop_level : 0u;
}

WASM_EXPORT
DWORD di_get_data_format(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    return (dev != NULL) ? dev->data_format : DI_FMT_NONE;
}

WASM_EXPORT
DWORD di_get_axis_mode(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    return (dev != NULL) ? dev->axis_mode : 0u;
}

/* ---- State machine (didev.c SetCooperativeLevel / SetDataFormat / Acquire / Unacquire) ---- */

WASM_EXPORT
HRESULT di_set_cooperative_level(int32_t handle, HWND_ID hwnd, DWORD flags) {
    DI_DEVICE *dev = di_get_dev(handle);
    DWORD valid_mask = DISCL_EXCLUSIVE | DISCL_NONEXCLUSIVE | DISCL_FOREGROUND | DISCL_BACKGROUND | DISCL_NOWINKEY;

    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->acquired) {
        return DIERR_ACQUIRED;
    }
    if ((flags & ~valid_mask) != 0u) {
        return DIERR_INVALIDPARAM;
    }
    if ((flags & (DISCL_EXCLUSIVE | DISCL_NONEXCLUSIVE)) == (DISCL_EXCLUSIVE | DISCL_NONEXCLUSIVE)) {
        return DIERR_INVALIDPARAM;
    }
    if ((flags & (DISCL_EXCLUSIVE | DISCL_NONEXCLUSIVE)) == 0u) {
        return DIERR_INVALIDPARAM;
    }
    if ((flags & (DISCL_FOREGROUND | DISCL_BACKGROUND)) == (DISCL_FOREGROUND | DISCL_BACKGROUND)) {
        return DIERR_INVALIDPARAM;
    }
    if ((flags & (DISCL_FOREGROUND | DISCL_BACKGROUND)) == 0u) {
        return DIERR_INVALIDPARAM;
    }
    if ((flags & (DISCL_FOREGROUND | DISCL_EXCLUSIVE)) != 0u && hwnd == 0u) {
        return DIERR_INVALIDPARAM;
    }
    if ((flags & DISCL_NOWINKEY) != 0u && (flags & DISCL_EXCLUSIVE) != 0u && dev->dev_type == DI_DEVTYPE_KEYBOARD) {
        /* Allowed on DX7+ foreground/background? NT5.1 allows DISCL_NOWINKEY with nonexclusive or exclusive. */
    }

    dev->hwnd = hwnd;
    dev->coop_level = flags;
    return DI_OK;
}

WASM_EXPORT
HRESULT di_set_data_format(int32_t handle, DWORD format_id) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->acquired) {
        return DIERR_ACQUIRED;
    }
    switch (format_id) {
    case DI_FMT_KEYBOARD:
        if (dev->dev_type != DI_DEVTYPE_KEYBOARD) {
            return DIERR_INVALIDPARAM;
        }
        break;
    case DI_FMT_MOUSE:
    case DI_FMT_MOUSE2:
        if (dev->dev_type != DI_DEVTYPE_MOUSE) {
            return DIERR_INVALIDPARAM;
        }
        break;
    case DI_FMT_JOYSTICK:
    case DI_FMT_JOYSTICK2:
        if (dev->dev_type != DI_DEVTYPE_JOYSTICK) {
            return DIERR_INVALIDPARAM;
        }
        break;
    default:
        return DIERR_INVALIDPARAM;
    }
    dev->data_format = format_id;
    return DI_OK;
}

WASM_EXPORT
HRESULT di_acquire(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    int32_t i;

    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->data_format == DI_FMT_NONE) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->acquired) {
        return DI_NOEFFECT;
    }
    if ((dev->coop_level & DISCL_FOREGROUND) != 0u && g_foreground_hwnd != 0u && dev->hwnd != g_foreground_hwnd) {
        return DIERR_OTHERAPPHASPRIO;
    }

    for (i = 0; i < DI_MAX_DEVICES; i++) {
        if (i != handle && g_devices[i].in_use && g_devices[i].acquired &&
            g_devices[i].dev_type == dev->dev_type) {
            if ((dev->coop_level & DISCL_EXCLUSIVE) != 0u ||
                (g_devices[i].coop_level & DISCL_EXCLUSIVE) != 0u) {
                return DIERR_OTHERAPPHASPRIO;
            }
        }
    }

    dev->acquired = TRUE;
    dev->input_lost = FALSE;
    return DI_OK;
}

WASM_EXPORT
HRESULT di_unacquire(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (!dev->acquired) {
        return DI_NOEFFECT;
    }
    dev->acquired = FALSE;
    return DI_OK;
}

WASM_EXPORT
void di_set_foreground_hwnd(HWND_ID hwnd) {
    int32_t i;
    g_foreground_hwnd = hwnd;
    for (i = 0; i < DI_MAX_DEVICES; i++) {
        if (g_devices[i].in_use && g_devices[i].acquired &&
            (g_devices[i].coop_level & DISCL_FOREGROUND) != 0u &&
            hwnd != 0u && g_devices[i].hwnd != hwnd) {
            g_devices[i].acquired = FALSE;
            g_devices[i].input_lost = TRUE;
        }
    }
}

WASM_EXPORT
HRESULT di_set_input_lost(int32_t handle, BOOL lost) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    dev->input_lost = lost ? TRUE : FALSE;
    if (lost) {
        dev->acquired = FALSE;
    }
    return DI_OK;
}

/* ---- Properties ---- */

WASM_EXPORT
HRESULT di_set_buffer_size(int32_t handle, DWORD size) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->acquired) {
        return DIERR_ACQUIRED;
    }
    if (size >= DI_MAX_BUFFER_SIZE) {
        size = DI_MAX_BUFFER_SIZE - 1u;
    }
    dev->buffer_size = size;
    dev->buf_head = 0u;
    dev->buf_tail = 0u;
    dev->buf_overflow = FALSE;
    return DI_OK;
}

WASM_EXPORT
DWORD di_get_buffer_size(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    return (dev != NULL) ? dev->buffer_size : 0u;
}

WASM_EXPORT
HRESULT di_set_axis_mode(int32_t handle, DWORD mode) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->acquired) {
        return DIERR_ACQUIRED;
    }
    if (mode != DIDF_ABSAXIS && mode != DIDF_RELAXIS) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->dev_type == DI_DEVTYPE_KEYBOARD) {
        return DIERR_UNSUPPORTED;
    }
    dev->axis_mode = mode;
    return DI_OK;
}

WASM_EXPORT
HRESULT di_set_axis_range(int32_t handle, BYTE axis_idx, LONG l_min, LONG l_max) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || axis_idx >= DI_JOY_AXES || l_max < l_min) {
        return DIERR_INVALIDPARAM;
    }
    JOYRANGECONVERT *cal = &dev->joy_cal[axis_idx];
    cal->lMin = l_min;
    cal->lMax = l_max;
    cal->lC = ccal_midpoint(l_min, l_max);
    ccal_recalc_range(cal);
    dev->joy_cooked_axes[axis_idx] = ccal_cook_range(cal, dev->joy_raw_axes[axis_idx]);
    return DI_OK;
}

WASM_EXPORT
LONG di_get_axis_range_min(int32_t handle, BYTE axis_idx) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || axis_idx >= DI_JOY_AXES) {
        return 0;
    }
    return dev->joy_cal[axis_idx].lMin;
}

WASM_EXPORT
LONG di_get_axis_range_max(int32_t handle, BYTE axis_idx) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || axis_idx >= DI_JOY_AXES) {
        return 0;
    }
    return dev->joy_cal[axis_idx].lMax;
}

WASM_EXPORT
HRESULT di_set_axis_deadzone(int32_t handle, BYTE axis_idx, DWORD dz) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || axis_idx >= DI_JOY_AXES || dz > RANGEDIVISIONS) {
        return DIERR_INVALIDPARAM;
    }
    JOYRANGECONVERT *cal = &dev->joy_cal[axis_idx];
    cal->dwDz = dz;
    ccal_recalc_range(cal);
    dev->joy_cooked_axes[axis_idx] = ccal_cook_range(cal, dev->joy_raw_axes[axis_idx]);
    return DI_OK;
}

WASM_EXPORT
DWORD di_get_axis_deadzone(int32_t handle, BYTE axis_idx) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || axis_idx >= DI_JOY_AXES) {
        return 0u;
    }
    return dev->joy_cal[axis_idx].dwDz;
}

WASM_EXPORT
HRESULT di_set_axis_saturation(int32_t handle, BYTE axis_idx, DWORD sat) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || axis_idx >= DI_JOY_AXES || sat > RANGEDIVISIONS) {
        return DIERR_INVALIDPARAM;
    }
    JOYRANGECONVERT *cal = &dev->joy_cal[axis_idx];
    cal->dwSat = sat;
    ccal_recalc_range(cal);
    dev->joy_cooked_axes[axis_idx] = ccal_cook_range(cal, dev->joy_raw_axes[axis_idx]);
    return DI_OK;
}

WASM_EXPORT
DWORD di_get_axis_saturation(int32_t handle, BYTE axis_idx) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || axis_idx >= DI_JOY_AXES) {
        return 0u;
    }
    return dev->joy_cal[axis_idx].dwSat;
}

WASM_EXPORT
HRESULT di_set_axis_calibration(
    int32_t handle,
    BYTE axis_idx,
    LONG p_min,
    LONG p_max,
    LONG p_center,
    BOOL raw_mode
) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || axis_idx >= DI_JOY_AXES || p_max < p_min) {
        return DIERR_INVALIDPARAM;
    }
    if (p_center < p_min) {
        p_center = p_min;
    }
    if (p_center > p_max) {
        p_center = p_max;
    }
    JOYRANGECONVERT *cal = &dev->joy_cal[axis_idx];
    cal->lPmin = p_min;
    cal->lPmax = p_max;
    cal->lPc = p_center;
    cal->fRaw = raw_mode ? TRUE : FALSE;
    ccal_recalc_range(cal);
    dev->joy_cooked_axes[axis_idx] = ccal_cook_range(cal, dev->joy_raw_axes[axis_idx]);
    return DI_OK;
}

WASM_EXPORT
BOOL di_get_axis_calibration_mode(int32_t handle, BYTE axis_idx) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || axis_idx >= DI_JOY_AXES) {
        return FALSE;
    }
    return dev->joy_cal[axis_idx].fRaw;
}

/* ---- DIK_* scancode mapping tables ---- */

WASM_EXPORT
BYTE di_vk_to_dik(BYTE vk, BYTE extended) {
    if (vk >= '0' && vk <= '9') {
        return (vk == '0') ? (BYTE)DIK_0 : (BYTE)(DIK_1 + (vk - '1'));
    }
    if (vk >= 'A' && vk <= 'Z') {
        static const BYTE alpha_map[26] = {
            DIK_A, DIK_B, DIK_C, DIK_D, DIK_E, DIK_F, DIK_G, DIK_H, DIK_I,
            DIK_J, DIK_K, DIK_L, DIK_M, DIK_N, DIK_O, DIK_P, DIK_Q, DIK_R,
            DIK_S, DIK_T, DIK_U, DIK_V, DIK_W, DIK_X, DIK_Y, DIK_Z
        };
        return alpha_map[vk - 'A'];
    }
    switch (vk) {
    case VK_ESCAPE:     return (BYTE)DIK_ESCAPE;
    case VK_BACK:       return (BYTE)DIK_BACK;
    case VK_TAB:        return (BYTE)DIK_TAB;
    case VK_RETURN:     return extended ? (BYTE)DIK_NUMPADENTER : (BYTE)DIK_RETURN;
    case VK_SPACE:      return (BYTE)DIK_SPACE;
    case VK_CAPITAL:    return (BYTE)DIK_CAPITAL;
    case VK_NUMLOCK:    return (BYTE)DIK_NUMLOCK;
    case VK_SCROLL:     return (BYTE)DIK_SCROLL;
    case VK_PAUSE:      return (BYTE)DIK_PAUSE;
    case VK_SNAPSHOT:   return (BYTE)DIK_SYSRQ;
    case VK_SHIFT:      return (BYTE)DIK_LSHIFT;
    case VK_LSHIFT:     return (BYTE)DIK_LSHIFT;
    case VK_RSHIFT:     return (BYTE)DIK_RSHIFT;
    case VK_CONTROL:    return extended ? (BYTE)DIK_RCONTROL : (BYTE)DIK_LCONTROL;
    case VK_LCONTROL:   return (BYTE)DIK_LCONTROL;
    case VK_RCONTROL:   return (BYTE)DIK_RCONTROL;
    case VK_MENU:       return extended ? (BYTE)DIK_RMENU : (BYTE)DIK_LMENU;
    case VK_LMENU:      return (BYTE)DIK_LMENU;
    case VK_RMENU:      return (BYTE)DIK_RMENU;
    case VK_LWIN:       return (BYTE)DIK_LWIN;
    case VK_RWIN:       return (BYTE)DIK_RWIN;
    case VK_APPS:       return (BYTE)DIK_APPS;
    case VK_INSERT:     return (BYTE)DIK_INSERT;
    case VK_DELETE:     return (BYTE)DIK_DELETE;
    case VK_HOME:       return (BYTE)DIK_HOME;
    case VK_END:        return (BYTE)DIK_END;
    case VK_PRIOR:      return (BYTE)DIK_PRIOR;
    case VK_NEXT:       return (BYTE)DIK_NEXT;
    case VK_UP:         return (BYTE)DIK_UP;
    case VK_DOWN:       return (BYTE)DIK_DOWN;
    case VK_LEFT:       return (BYTE)DIK_LEFT;
    case VK_RIGHT:      return (BYTE)DIK_RIGHT;
    case VK_NUMPAD0:    return (BYTE)DIK_NUMPAD0;
    case VK_NUMPAD1:    return (BYTE)DIK_NUMPAD1;
    case VK_NUMPAD2:    return (BYTE)DIK_NUMPAD2;
    case VK_NUMPAD3:    return (BYTE)DIK_NUMPAD3;
    case VK_NUMPAD4:    return (BYTE)DIK_NUMPAD4;
    case VK_NUMPAD5:    return (BYTE)DIK_NUMPAD5;
    case VK_NUMPAD6:    return (BYTE)DIK_NUMPAD6;
    case VK_NUMPAD7:    return (BYTE)DIK_NUMPAD7;
    case VK_NUMPAD8:    return (BYTE)DIK_NUMPAD8;
    case VK_NUMPAD9:    return (BYTE)DIK_NUMPAD9;
    case VK_MULTIPLY:   return (BYTE)DIK_MULTIPLY;
    case VK_ADD:        return (BYTE)DIK_ADD;
    case VK_SUBTRACT:   return (BYTE)DIK_SUBTRACT;
    case VK_DECIMAL:    return (BYTE)DIK_DECIMAL;
    case VK_DIVIDE:     return (BYTE)DIK_DIVIDE;
    case VK_F1:         return (BYTE)DIK_F1;
    case VK_F2:         return (BYTE)DIK_F2;
    case VK_F3:         return (BYTE)DIK_F3;
    case VK_F4:         return (BYTE)DIK_F4;
    case VK_F5:         return (BYTE)DIK_F5;
    case VK_F6:         return (BYTE)DIK_F6;
    case VK_F7:         return (BYTE)DIK_F7;
    case VK_F8:         return (BYTE)DIK_F8;
    case VK_F9:         return (BYTE)DIK_F9;
    case VK_F10:        return (BYTE)DIK_F10;
    case VK_F11:        return (BYTE)DIK_F11;
    case VK_F12:        return (BYTE)DIK_F12;
    case VK_OEM_1:      return (BYTE)DIK_SEMICOLON;
    case VK_OEM_PLUS:   return (BYTE)DIK_EQUALS;
    case VK_OEM_COMMA:  return (BYTE)DIK_COMMA;
    case VK_OEM_MINUS:  return (BYTE)DIK_MINUS;
    case VK_OEM_PERIOD: return (BYTE)DIK_PERIOD;
    case VK_OEM_2:      return (BYTE)DIK_SLASH;
    case VK_OEM_3:      return (BYTE)DIK_GRAVE;
    case VK_OEM_4:      return (BYTE)DIK_LBRACKET;
    case VK_OEM_5:      return (BYTE)DIK_BACKSLASH;
    case VK_OEM_6:      return (BYTE)DIK_RBRACKET;
    case VK_OEM_7:      return (BYTE)DIK_APOSTROPHE;
    case VK_OEM_102:    return (BYTE)DIK_OEM_102;
    default:            return 0u;
    }
}

WASM_EXPORT
BYTE di_dik_to_vk(BYTE dik) {
    switch (dik) {
    case DIK_ESCAPE:      return (BYTE)VK_ESCAPE;
    case DIK_1:           return '1';
    case DIK_2:           return '2';
    case DIK_3:           return '3';
    case DIK_4:           return '4';
    case DIK_5:           return '5';
    case DIK_6:           return '6';
    case DIK_7:           return '7';
    case DIK_8:           return '8';
    case DIK_9:           return '9';
    case DIK_0:           return '0';
    case DIK_MINUS:       return (BYTE)VK_OEM_MINUS;
    case DIK_EQUALS:      return (BYTE)VK_OEM_PLUS;
    case DIK_BACK:        return (BYTE)VK_BACK;
    case DIK_TAB:         return (BYTE)VK_TAB;
    case DIK_Q:           return 'Q';
    case DIK_W:           return 'W';
    case DIK_E:           return 'E';
    case DIK_R:           return 'R';
    case DIK_T:           return 'T';
    case DIK_Y:           return 'Y';
    case DIK_U:           return 'U';
    case DIK_I:           return 'I';
    case DIK_O:           return 'O';
    case DIK_P:           return 'P';
    case DIK_LBRACKET:    return (BYTE)VK_OEM_4;
    case DIK_RBRACKET:    return (BYTE)VK_OEM_6;
    case DIK_RETURN:      return (BYTE)VK_RETURN;
    case DIK_NUMPADENTER: return (BYTE)VK_RETURN;
    case DIK_LCONTROL:    return (BYTE)VK_LCONTROL;
    case DIK_RCONTROL:    return (BYTE)VK_RCONTROL;
    case DIK_A:           return 'A';
    case DIK_S:           return 'S';
    case DIK_D:           return 'D';
    case DIK_F:           return 'F';
    case DIK_G:           return 'G';
    case DIK_H:           return 'H';
    case DIK_J:           return 'J';
    case DIK_K:           return 'K';
    case DIK_L:           return 'L';
    case DIK_SEMICOLON:   return (BYTE)VK_OEM_1;
    case DIK_APOSTROPHE:  return (BYTE)VK_OEM_7;
    case DIK_GRAVE:       return (BYTE)VK_OEM_3;
    case DIK_LSHIFT:      return (BYTE)VK_LSHIFT;
    case DIK_RSHIFT:      return (BYTE)VK_RSHIFT;
    case DIK_BACKSLASH:   return (BYTE)VK_OEM_5;
    case DIK_Z:           return 'Z';
    case DIK_X:           return 'X';
    case DIK_C:           return 'C';
    case DIK_V:           return 'V';
    case DIK_B:           return 'B';
    case DIK_N:           return 'N';
    case DIK_M:           return 'M';
    case DIK_COMMA:       return (BYTE)VK_OEM_COMMA;
    case DIK_PERIOD:      return (BYTE)VK_OEM_PERIOD;
    case DIK_SLASH:       return (BYTE)VK_OEM_2;
    case DIK_MULTIPLY:    return (BYTE)VK_MULTIPLY;
    case DIK_LMENU:       return (BYTE)VK_LMENU;
    case DIK_RMENU:       return (BYTE)VK_RMENU;
    case DIK_SPACE:       return (BYTE)VK_SPACE;
    case DIK_CAPITAL:     return (BYTE)VK_CAPITAL;
    case DIK_F1:          return (BYTE)VK_F1;
    case DIK_F2:          return (BYTE)VK_F2;
    case DIK_F3:          return (BYTE)VK_F3;
    case DIK_F4:          return (BYTE)VK_F4;
    case DIK_F5:          return (BYTE)VK_F5;
    case DIK_F6:          return (BYTE)VK_F6;
    case DIK_F7:          return (BYTE)VK_F7;
    case DIK_F8:          return (BYTE)VK_F8;
    case DIK_F9:          return (BYTE)VK_F9;
    case DIK_F10:         return (BYTE)VK_F10;
    case DIK_F11:         return (BYTE)VK_F11;
    case DIK_F12:         return (BYTE)VK_F12;
    case DIK_NUMLOCK:     return (BYTE)VK_NUMLOCK;
    case DIK_SCROLL:      return (BYTE)VK_SCROLL;
    case DIK_NUMPAD7:     return (BYTE)VK_NUMPAD7;
    case DIK_NUMPAD8:     return (BYTE)VK_NUMPAD8;
    case DIK_NUMPAD9:     return (BYTE)VK_NUMPAD9;
    case DIK_SUBTRACT:    return (BYTE)VK_SUBTRACT;
    case DIK_NUMPAD4:     return (BYTE)VK_NUMPAD4;
    case DIK_NUMPAD5:     return (BYTE)VK_NUMPAD5;
    case DIK_NUMPAD6:     return (BYTE)VK_NUMPAD6;
    case DIK_ADD:         return (BYTE)VK_ADD;
    case DIK_NUMPAD1:     return (BYTE)VK_NUMPAD1;
    case DIK_NUMPAD2:     return (BYTE)VK_NUMPAD2;
    case DIK_NUMPAD3:     return (BYTE)VK_NUMPAD3;
    case DIK_NUMPAD0:     return (BYTE)VK_NUMPAD0;
    case DIK_DECIMAL:     return (BYTE)VK_DECIMAL;
    case DIK_OEM_102:     return (BYTE)VK_OEM_102;
    case DIK_DIVIDE:      return (BYTE)VK_DIVIDE;
    case DIK_SYSRQ:       return (BYTE)VK_SNAPSHOT;
    case DIK_PAUSE:       return (BYTE)VK_PAUSE;
    case DIK_HOME:        return (BYTE)VK_HOME;
    case DIK_UP:          return (BYTE)VK_UP;
    case DIK_PRIOR:       return (BYTE)VK_PRIOR;
    case DIK_LEFT:        return (BYTE)VK_LEFT;
    case DIK_RIGHT:       return (BYTE)VK_RIGHT;
    case DIK_END:         return (BYTE)VK_END;
    case DIK_DOWN:        return (BYTE)VK_DOWN;
    case DIK_NEXT:        return (BYTE)VK_NEXT;
    case DIK_INSERT:      return (BYTE)VK_INSERT;
    case DIK_DELETE:      return (BYTE)VK_DELETE;
    case DIK_LWIN:        return (BYTE)VK_LWIN;
    case DIK_RWIN:        return (BYTE)VK_RWIN;
    case DIK_APPS:        return (BYTE)VK_APPS;
    default:              return 0u;
    }
}

WASM_EXPORT
BOOL di_dik_is_extended(BYTE dik) {
    return (dik & 0x80u) != 0u ? TRUE : FALSE;
}

WASM_EXPORT
BYTE di_dik_to_ascii(BYTE dik, BYTE shift) {
    BYTE vk = di_dik_to_vk(dik);
    if (vk >= 'A' && vk <= 'Z') {
        return shift ? vk : (BYTE)(vk + 32u);
    }
    if (vk >= '0' && vk <= '9') {
        if (!shift) {
            return vk;
        }
        static const char shifted_digits[10] = {
            ')', '!', '@', '#', '$', '%', '^', '&', '*', '('
        };
        return (BYTE)shifted_digits[vk - '0'];
    }
    switch (dik) {
    case DIK_SPACE:       return ' ';
    case DIK_RETURN:      return '\r';
    case DIK_NUMPADENTER: return '\r';
    case DIK_TAB:         return '\t';
    case DIK_BACK:        return '\b';
    case DIK_MINUS:       return shift ? '_' : '-';
    case DIK_EQUALS:      return shift ? '+' : '=';
    case DIK_LBRACKET:    return shift ? '{' : '[';
    case DIK_RBRACKET:    return shift ? '}' : ']';
    case DIK_BACKSLASH:   return shift ? '|' : '\\';
    case DIK_SEMICOLON:   return shift ? ':' : ';';
    case DIK_APOSTROPHE:  return shift ? '"' : '\'';
    case DIK_GRAVE:       return shift ? '~' : '`';
    case DIK_COMMA:       return shift ? '<' : ',';
    case DIK_PERIOD:      return shift ? '>' : '.';
    case DIK_SLASH:       return shift ? '?' : '/';
    case DIK_MULTIPLY:    return '*';
    case DIK_ADD:         return '+';
    case DIK_SUBTRACT:    return '-';
    case DIK_DECIMAL:     return '.';
    case DIK_DIVIDE:      return '/';
    default:              return 0u;
    }
}

WASM_EXPORT
DWORD di_get_key_name(BYTE dik, BYTE *out_buf, DWORD out_cap) {
    const char *name;
    uint32_t len;
    uint32_t i;

    switch (dik) {
    case DIK_ESCAPE:      name = "Escape"; break;
    case DIK_BACK:        name = "Backspace"; break;
    case DIK_TAB:         name = "Tab"; break;
    case DIK_RETURN:      name = "Enter"; break;
    case DIK_NUMPADENTER: name = "Numpad Enter"; break;
    case DIK_SPACE:       name = "Space"; break;
    case DIK_LSHIFT:      name = "Left Shift"; break;
    case DIK_RSHIFT:      name = "Right Shift"; break;
    case DIK_LCONTROL:    name = "Left Ctrl"; break;
    case DIK_RCONTROL:    name = "Right Ctrl"; break;
    case DIK_LMENU:       name = "Left Alt"; break;
    case DIK_RMENU:       name = "Right Alt"; break;
    case DIK_UP:          name = "Up"; break;
    case DIK_DOWN:        name = "Down"; break;
    case DIK_LEFT:        name = "Left"; break;
    case DIK_RIGHT:       name = "Right"; break;
    case DIK_HOME:        name = "Home"; break;
    case DIK_END:         name = "End"; break;
    case DIK_PRIOR:       name = "Page Up"; break;
    case DIK_NEXT:        name = "Page Down"; break;
    case DIK_INSERT:      name = "Insert"; break;
    case DIK_DELETE:      name = "Delete"; break;
    case DIK_F1:          name = "F1"; break;
    case DIK_F2:          name = "F2"; break;
    case DIK_F3:          name = "F3"; break;
    case DIK_F4:          name = "F4"; break;
    case DIK_F5:          name = "F5"; break;
    case DIK_F6:          name = "F6"; break;
    case DIK_F7:          name = "F7"; break;
    case DIK_F8:          name = "F8"; break;
    case DIK_F9:          name = "F9"; break;
    case DIK_F10:         name = "F10"; break;
    case DIK_F11:         name = "F11"; break;
    case DIK_F12:         name = "F12"; break;
    default: {
        BYTE ch = di_dik_to_ascii(dik, 1u);
        if (ch >= 0x21u && ch <= 0x7Eu) {
            if (out_buf != NULL && out_cap >= 2u) {
                out_buf[0] = ch;
                out_buf[1] = 0u;
            }
            return 1u;
        }
        return 0u;
    }
    }

    len = di_strlen(name);
    if (out_buf != NULL && out_cap > 0u) {
        uint32_t copy_len = (len < out_cap - 1u) ? len : (out_cap - 1u);
        for (i = 0; i < copy_len; i++) {
            out_buf[i] = (BYTE)name[i];
        }
        out_buf[copy_len] = 0u;
        return copy_len;
    }
    return len;
}

/* ---- Keyboard input and GetDeviceState ---- */

WASM_EXPORT
HRESULT di_kbd_set_key(int32_t handle, BYTE dik, BYTE down, DWORD timestamp_ms) {
    DI_DEVICE *dev = di_get_dev(handle);
    BYTE val = down ? 0x80u : 0x00u;

    if (dev == NULL || dev->dev_type != DI_DEVTYPE_KEYBOARD) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->kbd_state[dik] != val) {
        dev->kbd_state[dik] = val;
        if (dev->acquired && dev->buffer_size > 0u) {
            di_ring_push(dev, (DWORD)dik, (DWORD)val, timestamp_ms);
        }
    }
    return DI_OK;
}

WASM_EXPORT
HRESULT di_kbd_set_vk(int32_t handle, BYTE vk, BYTE extended, BYTE down, DWORD timestamp_ms) {
    BYTE dik = di_vk_to_dik(vk, extended);
    if (dik == 0u) {
        return DIERR_OBJECTNOTFOUND;
    }
    return di_kbd_set_key(handle, dik, down, timestamp_ms);
}

WASM_EXPORT
BYTE di_kbd_get_key(int32_t handle, BYTE dik) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || dev->dev_type != DI_DEVTYPE_KEYBOARD) {
        return 0u;
    }
    return dev->kbd_state[dik];
}

WASM_EXPORT
HRESULT di_kbd_get_device_state(int32_t handle, BYTE *out_buf, DWORD out_size) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || dev->dev_type != DI_DEVTYPE_KEYBOARD || out_buf == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->input_lost) {
        return DIERR_INPUTLOST;
    }
    if (!dev->acquired) {
        return DIERR_NOTACQUIRED;
    }
    if (out_size != DI_KBD_KEYS) {
        return DIERR_INVALIDPARAM;
    }
    di_memcpy(out_buf, dev->kbd_state, DI_KBD_KEYS);
    return DI_OK;
}

/* ---- Mouse input and GetDeviceState ---- */

WASM_EXPORT
HRESULT di_mouse_move(int32_t handle, LONG dx, LONG dy, LONG dz, DWORD timestamp_ms) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || dev->dev_type != DI_DEVTYPE_MOUSE) {
        return DIERR_INVALIDPARAM;
    }
    dev->mouse_x += dx;
    dev->mouse_y += dy;
    dev->mouse_z += dz;
    dev->mouse_rel_x += dx;
    dev->mouse_rel_y += dy;
    dev->mouse_rel_z += dz;

    if (dev->acquired && dev->buffer_size > 0u) {
        if (dx != 0) {
            DWORD data = (dev->axis_mode == DIDF_RELAXIS) ? (DWORD)dx : (DWORD)dev->mouse_x;
            di_ring_push(dev, DIMOFS_X, data, timestamp_ms);
        }
        if (dy != 0) {
            DWORD data = (dev->axis_mode == DIDF_RELAXIS) ? (DWORD)dy : (DWORD)dev->mouse_y;
            di_ring_push(dev, DIMOFS_Y, data, timestamp_ms);
        }
        if (dz != 0) {
            DWORD data = (dev->axis_mode == DIDF_RELAXIS) ? (DWORD)dz : (DWORD)dev->mouse_z;
            di_ring_push(dev, DIMOFS_Z, data, timestamp_ms);
        }
    }
    return DI_OK;
}

WASM_EXPORT
HRESULT di_mouse_set_button(int32_t handle, BYTE button_idx, BYTE down, DWORD timestamp_ms) {
    DI_DEVICE *dev = di_get_dev(handle);
    BYTE val = down ? 0x80u : 0x00u;

    if (dev == NULL || dev->dev_type != DI_DEVTYPE_MOUSE || button_idx >= DI_MOUSE_BUTTONS) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->mouse_buttons[button_idx] != val) {
        dev->mouse_buttons[button_idx] = val;
        if (dev->acquired && dev->buffer_size > 0u) {
            di_ring_push(dev, DIMOFS_BUTTON0 + (DWORD)button_idx, (DWORD)val, timestamp_ms);
        }
    }
    return DI_OK;
}

WASM_EXPORT
LONG di_mouse_get_x(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    return (dev != NULL && dev->dev_type == DI_DEVTYPE_MOUSE) ? dev->mouse_x : 0;
}

WASM_EXPORT
LONG di_mouse_get_y(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    return (dev != NULL && dev->dev_type == DI_DEVTYPE_MOUSE) ? dev->mouse_y : 0;
}

WASM_EXPORT
LONG di_mouse_get_z(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    return (dev != NULL && dev->dev_type == DI_DEVTYPE_MOUSE) ? dev->mouse_z : 0;
}

WASM_EXPORT
BYTE di_mouse_get_button(int32_t handle, BYTE button_idx) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || dev->dev_type != DI_DEVTYPE_MOUSE || button_idx >= DI_MOUSE_BUTTONS) {
        return 0u;
    }
    return dev->mouse_buttons[button_idx];
}

WASM_EXPORT
HRESULT di_mouse_get_device_state(int32_t handle, BYTE *out_buf, DWORD out_size) {
    DI_DEVICE *dev = di_get_dev(handle);
    LONG out_x, out_y, out_z;

    if (dev == NULL || dev->dev_type != DI_DEVTYPE_MOUSE || out_buf == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->input_lost) {
        return DIERR_INPUTLOST;
    }
    if (!dev->acquired) {
        return DIERR_NOTACQUIRED;
    }

    if (dev->axis_mode == DIDF_RELAXIS) {
        out_x = dev->mouse_rel_x;
        out_y = dev->mouse_rel_y;
        out_z = dev->mouse_rel_z;
        dev->mouse_rel_x = 0;
        dev->mouse_rel_y = 0;
        dev->mouse_rel_z = 0;
    } else {
        out_x = dev->mouse_x;
        out_y = dev->mouse_y;
        out_z = dev->mouse_z;
    }

    if (out_size == (DWORD)sizeof(DIMOUSESTATE)) {
        DIMOUSESTATE st;
        st.lX = out_x;
        st.lY = out_y;
        st.lZ = out_z;
        di_memcpy(st.rgbButtons, dev->mouse_buttons, 4u);
        di_memcpy(out_buf, &st, (uint32_t)sizeof(st));
        return DI_OK;
    }
    if (out_size == (DWORD)sizeof(DIMOUSESTATE2)) {
        DIMOUSESTATE2 st2;
        st2.lX = out_x;
        st2.lY = out_y;
        st2.lZ = out_z;
        di_memcpy(st2.rgbButtons, dev->mouse_buttons, 8u);
        di_memcpy(out_buf, &st2, (uint32_t)sizeof(st2));
        return DI_OK;
    }
    return DIERR_INVALIDPARAM;
}

/* ---- Joystick input and GetDeviceState ---- */

WASM_EXPORT
HRESULT di_joy_set_axis(int32_t handle, BYTE axis_idx, LONG raw_value, DWORD timestamp_ms) {
    DI_DEVICE *dev = di_get_dev(handle);
    LONG cooked;

    if (dev == NULL || dev->dev_type != DI_DEVTYPE_JOYSTICK || axis_idx >= DI_JOY_AXES) {
        return DIERR_INVALIDPARAM;
    }
    dev->joy_raw_axes[axis_idx] = raw_value;
    cooked = ccal_cook_range(&dev->joy_cal[axis_idx], raw_value);
    if (dev->joy_cooked_axes[axis_idx] != cooked) {
        dev->joy_cooked_axes[axis_idx] = cooked;
        if (dev->acquired && dev->buffer_size > 0u) {
            di_ring_push(dev, (DWORD)axis_idx * 4u, (DWORD)cooked, timestamp_ms);
        }
    }
    return DI_OK;
}

WASM_EXPORT
HRESULT di_joy_set_pov(int32_t handle, BYTE pov_idx, DWORD pov_value, DWORD timestamp_ms) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || dev->dev_type != DI_DEVTYPE_JOYSTICK || pov_idx >= DI_JOY_POVS) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->joy_pov[pov_idx] != pov_value) {
        dev->joy_pov[pov_idx] = pov_value;
        if (dev->acquired && dev->buffer_size > 0u) {
            di_ring_push(dev, DIJOFS_POV0 + (DWORD)pov_idx * 4u, pov_value, timestamp_ms);
        }
    }
    return DI_OK;
}

WASM_EXPORT
HRESULT di_joy_set_button(int32_t handle, BYTE button_idx, BYTE down, DWORD timestamp_ms) {
    DI_DEVICE *dev = di_get_dev(handle);
    BYTE val = down ? 0x80u : 0x00u;

    if (dev == NULL || dev->dev_type != DI_DEVTYPE_JOYSTICK || button_idx >= DI_JOY_BUTTONS) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->joy_buttons[button_idx] != val) {
        dev->joy_buttons[button_idx] = val;
        if (dev->acquired && dev->buffer_size > 0u) {
            di_ring_push(dev, DIJOFS_BUTTON0 + (DWORD)button_idx, (DWORD)val, timestamp_ms);
        }
    }
    return DI_OK;
}

WASM_EXPORT
LONG di_joy_get_axis(int32_t handle, BYTE axis_idx) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || dev->dev_type != DI_DEVTYPE_JOYSTICK || axis_idx >= DI_JOY_AXES) {
        return 0;
    }
    return dev->joy_cooked_axes[axis_idx];
}

WASM_EXPORT
DWORD di_joy_get_pov(int32_t handle, BYTE pov_idx) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || dev->dev_type != DI_DEVTYPE_JOYSTICK || pov_idx >= DI_JOY_POVS) {
        return JOY_POVCENTERED;
    }
    return dev->joy_pov[pov_idx];
}

WASM_EXPORT
BYTE di_joy_get_button(int32_t handle, BYTE button_idx) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || dev->dev_type != DI_DEVTYPE_JOYSTICK || button_idx >= DI_JOY_BUTTONS) {
        return 0u;
    }
    return dev->joy_buttons[button_idx];
}

WASM_EXPORT
HRESULT di_joy_get_device_state(int32_t handle, BYTE *out_buf, DWORD out_size) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL || dev->dev_type != DI_DEVTYPE_JOYSTICK || out_buf == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->input_lost) {
        return DIERR_INPUTLOST;
    }
    if (!dev->acquired) {
        return DIERR_NOTACQUIRED;
    }

    if (out_size == (DWORD)sizeof(DIJOYSTATE)) {
        DIJOYSTATE js;
        di_memzero(&js, (uint32_t)sizeof(js));
        js.lX = dev->joy_cooked_axes[0];
        js.lY = dev->joy_cooked_axes[1];
        js.lZ = dev->joy_cooked_axes[2];
        js.lRx = dev->joy_cooked_axes[3];
        js.lRy = dev->joy_cooked_axes[4];
        js.lRz = dev->joy_cooked_axes[5];
        js.rglSlider[0] = dev->joy_cooked_axes[6];
        js.rglSlider[1] = dev->joy_cooked_axes[7];
        di_memcpy(js.rgdwPOV, dev->joy_pov, (uint32_t)sizeof(js.rgdwPOV));
        di_memcpy(js.rgbButtons, dev->joy_buttons, 32u);
        di_memcpy(out_buf, &js, (uint32_t)sizeof(js));
        return DI_OK;
    }
    if (out_size == (DWORD)sizeof(DIJOYSTATE2)) {
        DIJOYSTATE2 js2;
        di_memzero(&js2, (uint32_t)sizeof(js2));
        js2.lX = dev->joy_cooked_axes[0];
        js2.lY = dev->joy_cooked_axes[1];
        js2.lZ = dev->joy_cooked_axes[2];
        js2.lRx = dev->joy_cooked_axes[3];
        js2.lRy = dev->joy_cooked_axes[4];
        js2.lRz = dev->joy_cooked_axes[5];
        js2.rglSlider[0] = dev->joy_cooked_axes[6];
        js2.rglSlider[1] = dev->joy_cooked_axes[7];
        di_memcpy(js2.rgdwPOV, dev->joy_pov, (uint32_t)sizeof(js2.rgdwPOV));
        di_memcpy(js2.rgbButtons, dev->joy_buttons, 128u);
        di_memcpy(out_buf, &js2, (uint32_t)sizeof(js2));
        return DI_OK;
    }
    return DIERR_INVALIDPARAM;
}

/* ---- Buffered DIDEVICEOBJECTDATA APIs ---- */

WASM_EXPORT
HRESULT di_buf_push_event(int32_t handle, DWORD dw_ofs, DWORD dw_data, DWORD timestamp_ms) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->buffer_size == 0u) {
        return DIERR_NOTBUFFERED;
    }
    di_ring_push(dev, dw_ofs, dw_data, timestamp_ms);
    return DI_OK;
}

WASM_EXPORT
DWORD di_buf_count(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL) {
        return 0u;
    }
    return di_ring_count(dev);
}

WASM_EXPORT
BOOL di_buf_is_overflowed(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL) {
        return FALSE;
    }
    return dev->buf_overflow;
}

WASM_EXPORT
HRESULT di_buf_flush(int32_t handle) {
    DI_DEVICE *dev = di_get_dev(handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    dev->buf_head = 0u;
    dev->buf_tail = 0u;
    dev->buf_overflow = FALSE;
    return DI_OK;
}

WASM_EXPORT
HRESULT di_get_device_data(
    int32_t handle,
    DWORD cb_object_data,
    BYTE *out_buf,
    DWORD *in_out_count,
    DWORD flags
) {
    DI_DEVICE *dev = di_get_dev(handle);
    DWORD cap;
    DWORD avail;
    DWORD to_copy;
    DWORD idx;
    DWORD i;
    BOOL peek;
    HRESULT hr;

    if (dev == NULL || in_out_count == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if ((flags & ~DIGDD_PEEK) != 0u) {
        return DIERR_INVALIDPARAM;
    }
    if (cb_object_data != (DWORD)sizeof(DIDEVICEOBJECTDATA_DX7) &&
        cb_object_data != (DWORD)sizeof(DIDEVICEOBJECTDATA_DX8)) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->input_lost) {
        return DIERR_INPUTLOST;
    }
    if (!dev->acquired) {
        return DIERR_NOTACQUIRED;
    }
    if (dev->buffer_size == 0u) {
        return DIERR_NOTBUFFERED;
    }

    cap = di_ring_capacity(dev);
    avail = di_ring_count(dev);
    to_copy = *in_out_count;
    if (to_copy > avail) {
        to_copy = avail;
    }
    peek = (flags & DIGDD_PEEK) != 0u;

    if (out_buf != NULL && to_copy > 0u) {
        idx = dev->buf_tail;
        for (i = 0; i < to_copy; i++) {
            const DIDEVICEOBJECTDATA_DX7 *src = &dev->ring[idx];
            if (cb_object_data == (DWORD)sizeof(DIDEVICEOBJECTDATA_DX7)) {
                di_memcpy(out_buf + i * cb_object_data, src, (uint32_t)sizeof(DIDEVICEOBJECTDATA_DX7));
            } else {
                DIDEVICEOBJECTDATA_DX8 dst8;
                dst8.dwOfs = src->dwOfs;
                dst8.dwData = src->dwData;
                dst8.dwTimeStamp = src->dwTimeStamp;
                dst8.dwSequence = src->dwSequence;
                dst8.uAppData = 0u;
                di_memcpy(out_buf + i * cb_object_data, &dst8, (uint32_t)sizeof(DIDEVICEOBJECTDATA_DX8));
            }
            idx++;
            if (idx >= cap) {
                idx = 0u;
            }
        }
    }

    if (!peek) {
        dev->buf_tail += to_copy;
        if (dev->buf_tail >= cap) {
            dev->buf_tail %= cap;
        }
    }

    *in_out_count = to_copy;
    hr = dev->buf_overflow ? DI_BUFFEROVERFLOW : DI_OK;
    if (!peek) {
        dev->buf_overflow = FALSE;
    }
    return hr;
}
