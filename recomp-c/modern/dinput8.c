/*
 * Modern Windows dinput8.dll (DirectInput 8) core logic ported to standalone C
 * for wasm32-freestanding.
 *
 * Verified specification and repository origins:
 *   - Windows DirectInput 8 SDK contract (dinput.h, DIRECTINPUT_VERSION=0x0800):
 *       DirectInput8Create, IID_IDirectInput8A / IID_IDirectInput8W,
 *       GUID_SysMouse / GUID_SysKeyboard / GUID_Joystick,
 *       DI8DEVCLASS_* / DI8DEVTYPE_* / DIEDFL_* / DIENUM_*,
 *       DI_OK / DI_BUFFEROVERFLOW / DI_PROPNOEFFECT / DI_NOEFFECT /
 *       DI_POLLEDDEVICE / DI_SETTINGSNOTSAVED / DIERR_* HRESULT codes,
 *       DISCL_* cooperative level flags, DIDF_ABSAXIS / DIDF_RELAXIS,
 *       DIGDD_PEEK, DIMOFS_* / DIJOFS_* offsets, DISEQUENCE_COMPARE,
 *       DIPH_* / DIPROP_* / DIPROPHEADER / DIPROPDWORD / DIPROPRANGE,
 *       DIMOUSESTATE (16B) / DIMOUSESTATE2 (20B),
 *       DIJOYSTATE (80B) / DIJOYSTATE2 (272B),
 *       DIDEVICEOBJECTDATA (DX8 20B with uAppData),
 *       DIACTION / DIACTIONFORMAT / DIDBAM_* / DIDSAM_* / DIA_* / DIAH_*
 *       action map validation and binding.
 *   - Repository overlapping contracts:
 *       recomp-c/nt51/dinput.c
 *         (calibration MulDiv, deadzone/saturation/range cooking,
 *          sequence numbering skipping 0, ring overflow semantics,
 *          cooperative level and Acquire/Unacquire state machine)
 *       src/nt/x86hle/winGraphics.ts
 *         (dispatchDInput8, IDirectInput8 and IDirectInputDevice8 vtable
 *          method contracts, 256B keyboard / 16B-20B mouse GetDeviceState,
 *          20B DX8 GetDeviceData stride)
 *
 * Zero imports, static pools, no libc, plain ASCII only.
 * All 8-bit parameters callable from JS wasm use BYTE (uint8_t).
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Base Win32 / DirectInput types (wasm32 ILP32 ABI) ---- */

typedef int32_t  BOOL;
typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint32_t UINT;
typedef int32_t  LONG;
typedef int32_t  HRESULT;
typedef uint32_t HWND_ID;
typedef uint32_t UINT_PTR;

#define TRUE  1
#define FALSE 0
#ifndef NULL
#define NULL ((void *)0)
#endif

#define DIRECTINPUT_VERSION            0x0800u

/* ---- HRESULT / DIERR_* codes (dinput.h, winerror.h) ---- */

#define S_OK                           ((HRESULT)0x00000000u)
#define S_FALSE                        ((HRESULT)0x00000001u)
#define E_FAIL                         ((HRESULT)0x80004005u)
#define E_INVALIDARG                   ((HRESULT)0x80070057u)
#define E_OUTOFMEMORY                  ((HRESULT)0x8007000Eu)
#define E_NOTIMPL                      ((HRESULT)0x80004001u)
#define E_NOINTERFACE                  ((HRESULT)0x80004002u)
#define E_ACCESSDENIED                 ((HRESULT)0x80070005u)

#define MAKE_WIN32_HRESULT(code)       ((HRESULT)(0x80070000u | ((uint32_t)(code) & 0xFFFFu)))

#define DI_OK                          S_OK
#define DI_NOTATTACHED                 S_FALSE
#define DI_BUFFEROVERFLOW              S_FALSE
#define DI_PROPNOEFFECT                S_FALSE
#define DI_NOEFFECT                    S_FALSE
#define DI_POLLEDDEVICE                ((HRESULT)0x00000002u)
#define DI_SETTINGSNOTSAVED            ((HRESULT)0x0000000Bu)

#define DIERR_OLDDIRECTINPUTVERSION    MAKE_WIN32_HRESULT(1150u)
#define DIERR_BETADIRECTINPUTVERSION   MAKE_WIN32_HRESULT(1153u)
#define DIERR_NOTFOUND                 MAKE_WIN32_HRESULT(2u)
#define DIERR_OBJECTNOTFOUND           MAKE_WIN32_HRESULT(2u)
#define DIERR_INVALIDPARAM             E_INVALIDARG
#define DIERR_GENERIC                  E_FAIL
#define DIERR_OUTOFMEMORY              E_OUTOFMEMORY
#define DIERR_UNSUPPORTED              E_NOTIMPL
#define DIERR_NOINTERFACE              E_NOINTERFACE
#define DIERR_NOTINITIALIZED           MAKE_WIN32_HRESULT(21u)
#define DIERR_ALREADYINITIALIZED       MAKE_WIN32_HRESULT(1247u)
#define DIERR_OTHERAPPHASPRIO          E_ACCESSDENIED
#define DIERR_INPUTLOST                MAKE_WIN32_HRESULT(30u)
#define DIERR_ACQUIRED                 MAKE_WIN32_HRESULT(170u)
#define DIERR_NOTACQUIRED              MAKE_WIN32_HRESULT(12u)
#define DIERR_READONLY                 E_ACCESSDENIED
#define DIERR_HANDLEEXISTS             E_ACCESSDENIED
#define DIERR_NOAGGREGATION            ((HRESULT)0x80040110u)
#define DIERR_DEVICEFULL               ((HRESULT)0x80040201u)
#define DIERR_MOREDATA                 ((HRESULT)0x80040202u)
#define DIERR_NOTBUFFERED              ((HRESULT)0x80040207u)
#define DIERR_INCOMPLETEEFFECT         ((HRESULT)0x80040206u)

/* ---- Device classes, types, and enum flags (dinput.h DX8) ---- */

#define DI8DEVCLASS_ALL                0u
#define DI8DEVCLASS_DEVICE             1u
#define DI8DEVCLASS_POINTER            2u
#define DI8DEVCLASS_KEYBOARD           3u
#define DI8DEVCLASS_GAMECTRL           4u

#define DI8DEVTYPE_DEVICE              0x11u
#define DI8DEVTYPE_MOUSE               0x12u
#define DI8DEVTYPE_KEYBOARD            0x13u
#define DI8DEVTYPE_JOYSTICK            0x14u
#define DI8DEVTYPE_GAMEPAD             0x15u
#define DI8DEVTYPE_DRIVING             0x16u
#define DI8DEVTYPE_FLIGHT              0x17u
#define DI8DEVTYPE_1STPERSON           0x18u
#define DI8DEVTYPE_DEVICECTRL          0x19u
#define DI8DEVTYPE_SCREENPOINTER       0x1Au
#define DI8DEVTYPE_REMOTE              0x1Bu
#define DI8DEVTYPE_SUPPLEMENTAL        0x1Cu

#define DI8DEVTYPEMOUSE_TRADITIONAL    2u
#define DI8DEVTYPEKEYBOARD_PCENH       4u
#define DI8DEVTYPEJOYSTICK_STANDARD    2u

#define DIEDFL_ALLDEVICES              0x00000000u
#define DIEDFL_ATTACHEDONLY            0x00000001u
#define DIEDFL_FORCEFEEDBACK           0x00000100u
#define DIEDFL_INCLUDEALIASES          0x00010000u
#define DIEDFL_INCLUDEPHANTOMS         0x00020000u
#define DIEDFL_INCLUDEHIDDEN           0x00040000u

#define DIENUM_STOP                    0u
#define DIENUM_CONTINUE                1u

/* GUID classification IDs for our helper APIs */
#define DI8_GUID_UNKNOWN               0u
#define DI8_GUID_MOUSE                 1u
#define DI8_GUID_KEYBOARD              2u
#define DI8_GUID_JOYSTICK              3u
#define DI8_GUID_IID_IDIRECTINPUT8A    4u
#define DI8_GUID_IID_IDIRECTINPUT8W    5u

/* ---- Cooperative level, data format, and GetDeviceData flags ---- */

#define DISCL_EXCLUSIVE                0x00000001u
#define DISCL_NONEXCLUSIVE             0x00000002u
#define DISCL_FOREGROUND               0x00000004u
#define DISCL_BACKGROUND               0x00000008u
#define DISCL_NOWINKEY                 0x00000010u
#define DISCL_VALID_MASK               0x0000001Fu

#define DIDF_ABSAXIS                   0x00000001u
#define DIDF_RELAXIS                   0x00000002u
#define DIDF_VALID_MASK                0x00000003u

#define DIGDD_PEEK                     0x00000001u

#define DI8_FMT_NONE                   0u
#define DI8_FMT_KEYBOARD               1u
#define DI8_FMT_MOUSE                  2u
#define DI8_FMT_MOUSE2                 3u
#define DI8_FMT_JOYSTICK               4u
#define DI8_FMT_JOYSTICK2              5u

/* ---- Property IDs and how flags (dinput.h) ---- */

#define DIPH_DEVICE                    0u
#define DIPH_BYOFFSET                  1u
#define DIPH_BYID                      2u
#define DIPH_BYUSAGE                   3u

#define DIPROP_BUFFERSIZE              1u
#define DIPROP_AXISMODE                2u
#define DIPROP_GRANULARITY             3u
#define DIPROP_RANGE                   4u
#define DIPROP_DEADZONE                5u
#define DIPROP_SATURATION              6u
#define DIPROP_FFGAIN                  7u
#define DIPROP_AUTOCENTER              9u
#define DIPROP_CALIBRATIONMODE         11u

#define DIPROPAXISMODE_ABS             0u
#define DIPROPAXISMODE_REL             1u
#define DIPROPAUTOCENTER_OFF           0u
#define DIPROPAUTOCENTER_ON            1u
#define DIPROPCALIBRATIONMODE_COOKED   0u
#define DIPROPCALIBRATIONMODE_RAW      1u

#define DIPROPRANGE_NOMIN              ((LONG)0x80000000u)
#define DIPROPRANGE_NOMAX              ((LONG)0x7FFFFFFFu)

/* ---- Action map constants (dinput.h DX8) ---- */

#define DIA_FORCEFEEDBACK              0x00000001u
#define DIA_APPMAPPED                  0x00000002u
#define DIA_APPNOMAP                   0x00000004u
#define DIA_NORANGE                    0x00000008u
#define DIA_APPFIXED                   0x00000010u

#define DIAH_UNMAPPED                  0x00000000u
#define DIAH_USERCONFIG                0x00000001u
#define DIAH_APPREQUESTED              0x00000002u
#define DIAH_HWAPP                     0x00000004u
#define DIAH_HWDEFAULT                 0x00000008u
#define DIAH_DEFAULT                   0x00000020u
#define DIAH_ERROR                     0x80000000u

#define DIDBAM_DEFAULT                 0x00000000u
#define DIDBAM_PRESERVE                0x00000001u
#define DIDBAM_INITIALIZE              0x00000002u
#define DIDBAM_HWDEFAULTS              0x00000004u
#define DIDBAM_VALID_MASK              0x00000007u

#define DIDSAM_DEFAULT                 0x00000000u
#define DIDSAM_NOUSER                  0x00000001u
#define DIDSAM_FORCESAVE               0x00000002u
#define DIDSAM_VALID_MASK              0x00000003u

#define DISEM_CLASS_MASK               0xFF000000u
#define DISEM_KEYBOARD                 0x81000000u
#define DISEM_MOUSE                    0x82000000u
#define DISEM_TYPE_MASK                0x0000FF00u
#define DISEM_TYPE_AXIS                0x00000200u
#define DISEM_TYPE_BUTTON              0x00000400u
#define DISEM_TYPE_POV                 0x00000600u
#define DISEM_INDEX_MASK               0x000000FFu

#define DIDFT_AXIS                     0x00000003u
#define DIDFT_BUTTON                   0x0000000Cu
#define DIDFT_PSHBUTTON                0x00000004u
#define DIDFT_POV                      0x00000010u
#define DIDFT_MAKEINSTANCE(n)          (((DWORD)(n) & 0xFFFFu) << 8)

/* ---- Device offsets (dinput.h) ---- */

#define DIMOFS_X                       0u
#define DIMOFS_Y                       4u
#define DIMOFS_Z                       8u
#define DIMOFS_BUTTON0                 12u

#define DIJOFS_X                       0u
#define DIJOFS_Y                       4u
#define DIJOFS_Z                       8u
#define DIJOFS_RX                      12u
#define DIJOFS_RY                      16u
#define DIJOFS_RZ                      20u
#define DIJOFS_SLIDER0                 24u
#define DIJOFS_SLIDER1                 28u
#define DIJOFS_POV0                    32u
#define DIJOFS_BUTTON0                 48u

/* ---- Calibration constants ---- */

#define RANGEDIVISIONS                 10000u
#define JOY_POVCENTERED                0xFFFFFFFFu
#define JOY_POVFORWARD                 0u
#define JOY_POVRIGHT                   9000u
#define JOY_POVBACKWARD                18000u
#define JOY_POVLEFT                    27000u

/* ---- Pool limits ---- */

#define DI8_MAX_INTERFACES             8u
#define DI8_MAX_DEVICES                16u
#define DI8_MAX_RING_EVENTS            256u
#define DI8_MAX_KBD_KEYS               256u
#define DI8_MAX_MOUSE_BUTTONS          8u
#define DI8_MAX_JOY_AXES               8u
#define DI8_MAX_JOY_POVS               4u
#define DI8_MAX_JOY_BUTTONS            128u
#define DI8_MAX_MAPPED_ACTIONS         32u
#define DI8_SCRATCH_SIZE               4096u

/* ---- Exact SDK structures (wasm32 ILP32 ABI) ---- */

typedef struct DI8_GUID {
    DWORD Data1;
    WORD  Data2;
    WORD  Data3;
    BYTE  Data4[8];
} DI8_GUID;

typedef struct DIPROPHEADER {
    DWORD dwSize;
    DWORD dwHeaderSize;
    DWORD dwObj;
    DWORD dwHow;
} DIPROPHEADER;

typedef struct DIPROPDWORD {
    DIPROPHEADER diph;
    DWORD        dwData;
} DIPROPDWORD;

typedef struct DIPROPRANGE {
    DIPROPHEADER diph;
    LONG         lMin;
    LONG         lMax;
} DIPROPRANGE;

typedef struct DIMOUSESTATE {
    LONG lX;
    LONG lY;
    LONG lZ;
    BYTE rgbButtons[4];
} DIMOUSESTATE;

typedef struct DIMOUSESTATE2 {
    LONG lX;
    LONG lY;
    LONG lZ;
    BYTE rgbButtons[8];
} DIMOUSESTATE2;

typedef struct DIJOYSTATE {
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

typedef struct DIJOYSTATE2 {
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

typedef struct DIDEVICEOBJECTDATA {
    DWORD    dwOfs;
    DWORD    dwData;
    DWORD    dwTimeStamp;
    DWORD    dwSequence;
    UINT_PTR uAppData;
} DIDEVICEOBJECTDATA;

typedef struct DI8_FILETIME {
    DWORD dwLowDateTime;
    DWORD dwHighDateTime;
} DI8_FILETIME;

typedef struct DIACTION {
    UINT_PTR uAppData;
    DWORD    dwSemantic;
    DWORD    dwFlags;
    DWORD    lptszActionName; /* Guest pointer or string ID (ILP32) */
    DI8_GUID guidInstance;
    DWORD    dwObjID;
    DWORD    dwHow;
} DIACTION;

typedef struct DIACTIONFORMAT_HEADER {
    DWORD        dwSize;
    DWORD        dwActionSize;
    DWORD        dwDataSize;
    DWORD        dwNumActions;
    DWORD        rgoAction; /* Pointer in caller address space (ILP32) */
    DI8_GUID     guidActionMap;
    DWORD        dwGenre;
    DWORD        dwBufferSize;
    LONG         lAxisMin;
    LONG         lAxisMax;
    DWORD        hInstString;
    DI8_FILETIME ftTimeStamp;
    DWORD        dwCRC;
} DIACTIONFORMAT_HEADER;

/* Exported compact enumeration record returned by di8_enum_devices */
typedef struct DI8_ENUM_RECORD {
    DI8_GUID guidInstance;
    DI8_GUID guidProduct;
    DWORD    dwDevType;
    DWORD    dwDevClass;
    DWORD    dwFlags;
    char     szInstanceName[32];
} DI8_ENUM_RECORD;

typedef struct DI8_ACTION_BINDING {
    BOOL     active;
    DWORD    dwOfs;
    DWORD    dwSemantic;
    DWORD    dwObjID;
    UINT_PTR uAppData;
    DWORD    dwHow;
} DI8_ACTION_BINDING;

typedef struct DI8_AXIS_STATE {
    LONG  lMin;
    LONG  lMax;
    DWORD dwDeadzone;   /* 0..10000 */
    DWORD dwSaturation; /* 0..10000 */
    DWORD dwGranularity;
    BOOL  rawMode;      /* DIPROPCALIBRATIONMODE_RAW */
} DI8_AXIS_STATE;

typedef struct DI8_INTERFACE {
    BOOL  used;
    DWORD refCount;
    DWORD dwVersion;
    BOOL  unicode;
} DI8_INTERFACE;

typedef struct DI8_DEVICE {
    BOOL     used;
    DWORD    refCount;
    int32_t  ownerInterface;
    DWORD    devClass;
    DWORD    devType;
    DI8_GUID guidInstance;

    BOOL     attached;
    BOOL     inputLost;
    BOOL     acquired;
    HWND_ID  coopHwnd;
    DWORD    coopFlags;
    DWORD    dataFormat;
    DWORD    dataSize;
    DWORD    axisMode;    /* DIPROPAXISMODE_ABS / REL */
    DWORD    autoCenter;
    DWORD    ffGain;      /* 0..10000 */

    DWORD    bufferSize;  /* 0 = unbuffered, 1..DI8_MAX_RING_EVENTS */
    DWORD    bufHead;
    DWORD    bufTail;
    DWORD    bufCount;
    BOOL     bufOverflow;
    DIDEVICEOBJECTDATA ring[DI8_MAX_RING_EVENTS];

    BYTE     kbdKeys[DI8_MAX_KBD_KEYS];

    LONG     mouseX;
    LONG     mouseY;
    LONG     mouseZ;
    LONG     mouseRelX;
    LONG     mouseRelY;
    LONG     mouseRelZ;
    BYTE     mouseButtons[DI8_MAX_MOUSE_BUTTONS];

    LONG     joyRawAxes[DI8_MAX_JOY_AXES];
    LONG     joyCookedAxes[DI8_MAX_JOY_AXES];
    DWORD    joyPov[DI8_MAX_JOY_POVS];
    BYTE     joyButtons[DI8_MAX_JOY_BUTTONS];

    DI8_AXIS_STATE axes[DI8_MAX_JOY_AXES];

    DWORD              mappedActionCount;
    DI8_ACTION_BINDING mappedActions[DI8_MAX_MAPPED_ACTIONS];
} DI8_DEVICE;

/* Verify exact DirectInput 8 ILP32 struct sizes */
_Static_assert(sizeof(DI8_GUID) == 16, "DI8_GUID must be 16 bytes");
_Static_assert(sizeof(DIPROPHEADER) == 16, "DIPROPHEADER must be 16 bytes");
_Static_assert(sizeof(DIPROPDWORD) == 20, "DIPROPDWORD must be 20 bytes");
_Static_assert(sizeof(DIPROPRANGE) == 24, "DIPROPRANGE must be 24 bytes");
_Static_assert(sizeof(DIMOUSESTATE) == 16, "DIMOUSESTATE must be 16 bytes");
_Static_assert(sizeof(DIMOUSESTATE2) == 20, "DIMOUSESTATE2 must be 20 bytes");
_Static_assert(sizeof(DIJOYSTATE) == 80, "DIJOYSTATE must be 80 bytes");
_Static_assert(sizeof(DIJOYSTATE2) == 272, "DIJOYSTATE2 must be 272 bytes");
_Static_assert(sizeof(DIDEVICEOBJECTDATA) == 20, "DX8 DIDEVICEOBJECTDATA must be 20 bytes");
_Static_assert(sizeof(DIACTION) == 40, "DIACTION must be 40 bytes");
_Static_assert(sizeof(DIACTIONFORMAT_HEADER) == 68, "DIACTIONFORMAT header must be 68 bytes");

/* ---- Standard DirectInput 8 GUID constants (dinput.h) ---- */

static const DI8_GUID kIID_IDirectInput8A = {
    0xBF798030u, 0x483Au, 0x4DA2u,
    { 0xAAu, 0x99u, 0x5Du, 0x64u, 0xEDu, 0x36u, 0x97u, 0x00u }
};

static const DI8_GUID kIID_IDirectInput8W = {
    0xBF798031u, 0x483Au, 0x4DA2u,
    { 0xAAu, 0x99u, 0x5Du, 0x64u, 0xEDu, 0x36u, 0x97u, 0x00u }
};

static const DI8_GUID kGUID_SysMouse = {
    0x6F1D2B60u, 0xD5A0u, 0x11CFu,
    { 0xBFu, 0xC7u, 0x44u, 0x45u, 0x53u, 0x54u, 0x00u, 0x00u }
};

static const DI8_GUID kGUID_SysKeyboard = {
    0x6F1D2B61u, 0xD5A0u, 0x11CFu,
    { 0xBFu, 0xC7u, 0x44u, 0x45u, 0x53u, 0x54u, 0x00u, 0x00u }
};

static const DI8_GUID kGUID_Joystick = {
    0x6F1D2B70u, 0xD5A0u, 0x11CFu,
    { 0xBFu, 0xC7u, 0x44u, 0x45u, 0x53u, 0x54u, 0x00u, 0x00u }
};

/* ---- Static global pools ---- */

static DI8_INTERFACE g_interfaces[DI8_MAX_INTERFACES];
static DI8_DEVICE    g_devices[DI8_MAX_DEVICES];
static HWND_ID       g_foreground_hwnd = 1u;
static DWORD         g_next_sequence = 1u;
static BYTE          g_scratch[DI8_SCRATCH_SIZE];

/* ---- Freestanding memory helpers ---- */

static void di8_memzero(void *dst, uint32_t n) {
    BYTE *p = (BYTE *)dst;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        p[i] = 0u;
    }
}

static void di8_memcpy(void *dst, const void *src, uint32_t n) {
    BYTE *d = (BYTE *)dst;
    const BYTE *s = (const BYTE *)src;
    uint32_t i;
    for (i = 0u; i < n; i++) {
        d[i] = s[i];
    }
}

static BOOL di8_guid_equal(const DI8_GUID *a, const DI8_GUID *b) {
    const BYTE *pa = (const BYTE *)a;
    const BYTE *pb = (const BYTE *)b;
    uint32_t i;
    if (a == NULL || b == NULL) {
        return FALSE;
    }
    for (i = 0u; i < 16u; i++) {
        if (pa[i] != pb[i]) {
            return FALSE;
        }
    }
    return TRUE;
}

static void di8_copy_ascii(char *dst, uint32_t cap, const char *src) {
    uint32_t i = 0u;
    if (dst == NULL || cap == 0u) {
        return;
    }
    if (src != NULL) {
        while (src[i] != '\0' && i + 1u < cap) {
            dst[i] = src[i];
            i++;
        }
    }
    dst[i] = '\0';
}

/* ---- Internal lookup & validation helpers ---- */

static DI8_INTERFACE *get_iface(int32_t handle) {
    if (handle < 0 || (uint32_t)handle >= DI8_MAX_INTERFACES) {
        return NULL;
    }
    if (!g_interfaces[handle].used) {
        return NULL;
    }
    return &g_interfaces[handle];
}

static DI8_DEVICE *get_dev(int32_t handle) {
    if (handle < 0 || (uint32_t)handle >= DI8_MAX_DEVICES) {
        return NULL;
    }
    if (!g_devices[handle].used) {
        return NULL;
    }
    return &g_devices[handle];
}

static DWORD next_seq_internal(void) {
    DWORD seq = g_next_sequence;
    if (seq == 0u) {
        seq = 1u;
    }
    g_next_sequence = seq + 1u;
    if (g_next_sequence == 0u) {
        g_next_sequence = 1u;
    }
    return seq;
}

static void init_default_axes(DI8_DEVICE *dev) {
    uint32_t i;
    for (i = 0u; i < DI8_MAX_JOY_AXES; i++) {
        dev->axes[i].lMin = 0;
        dev->axes[i].lMax = 65535;
        dev->axes[i].dwDeadzone = 0u;
        dev->axes[i].dwSaturation = RANGEDIVISIONS;
        dev->axes[i].dwGranularity = 1u;
        dev->axes[i].rawMode = FALSE;
        dev->joyRawAxes[i] = 32767;
        dev->joyCookedAxes[i] = 32767;
    }
    for (i = 0u; i < DI8_MAX_JOY_POVS; i++) {
        dev->joyPov[i] = JOY_POVCENTERED;
    }
}

static UINT_PTR lookup_action_appdata_internal(const DI8_DEVICE *dev, DWORD dwOfs) {
    uint32_t i;
    for (i = 0u; i < dev->mappedActionCount; i++) {
        if (dev->mappedActions[i].active && dev->mappedActions[i].dwOfs == dwOfs) {
            return dev->mappedActions[i].uAppData;
        }
    }
    return 0u;
}

static void ring_push_internal(
    DI8_DEVICE *dev,
    DWORD dwOfs,
    DWORD dwData,
    DWORD timestampMs,
    UINT_PTR uAppData,
    BOOL useMappedAppData
) {
    DWORD cap;
    DIDEVICEOBJECTDATA ev;
    if (dev->bufferSize == 0u) {
        return;
    }
    cap = dev->bufferSize;
    if (cap > DI8_MAX_RING_EVENTS) {
        cap = DI8_MAX_RING_EVENTS;
    }

    ev.dwOfs = dwOfs;
    ev.dwData = dwData;
    ev.dwTimeStamp = timestampMs;
    ev.dwSequence = next_seq_internal();
    ev.uAppData = useMappedAppData ? lookup_action_appdata_internal(dev, dwOfs) : uAppData;

    if (dev->bufCount >= cap) {
        /* Overwrite oldest entry and latch overflow (DirectInput ring semantics). */
        dev->bufOverflow = TRUE;
        dev->ring[dev->bufTail] = ev;
        dev->bufTail++;
        if (dev->bufTail >= cap) {
            dev->bufTail = 0u;
        }
        dev->bufHead = dev->bufTail;
        dev->bufCount = cap;
        return;
    }

    dev->ring[dev->bufHead] = ev;
    dev->bufHead++;
    if (dev->bufHead >= cap) {
        dev->bufHead = 0u;
    }
    dev->bufCount++;
}

static LONG cook_axis_internal(const DI8_AXIS_STATE *axis, LONG rawVal) {
    int64_t lMin;
    int64_t lMax;
    int64_t lCenter;
    int64_t span;
    int64_t dz;
    int64_t sat;
    int64_t delta;
    int64_t absDelta;
    int64_t scaled;

    if (axis == NULL) {
        return rawVal;
    }
    if (axis->rawMode) {
        return rawVal;
    }

    lMin = (int64_t)axis->lMin;
    lMax = (int64_t)axis->lMax;
    if (lMax <= lMin) {
        return axis->lMin;
    }

    /* Clamp raw value against physical 0..65535 range before scaling. */
    if (rawVal < 0) {
        rawVal = 0;
    } else if (rawVal > 65535) {
        rawVal = 65535;
    }

    /* Convert 0..65535 into centered bipolar -10000..+10000 for deadzone/saturation. */
    delta = (((int64_t)rawVal - 32767) * (int64_t)RANGEDIVISIONS) / 32768;
    if (delta < -(int64_t)RANGEDIVISIONS) {
        delta = -(int64_t)RANGEDIVISIONS;
    } else if (delta > (int64_t)RANGEDIVISIONS) {
        delta = (int64_t)RANGEDIVISIONS;
    }

    dz = (int64_t)axis->dwDeadzone;
    sat = (int64_t)axis->dwSaturation;
    if (dz > (int64_t)RANGEDIVISIONS) {
        dz = (int64_t)RANGEDIVISIONS;
    }
    if (sat > (int64_t)RANGEDIVISIONS) {
        sat = (int64_t)RANGEDIVISIONS;
    }

    absDelta = delta < 0 ? -delta : delta;
    if (absDelta <= dz) {
        scaled = 0;
    } else if (absDelta >= sat || sat <= dz) {
        scaled = delta < 0 ? -(int64_t)RANGEDIVISIONS : (int64_t)RANGEDIVISIONS;
    } else {
        int64_t mag = ((absDelta - dz) * (int64_t)RANGEDIVISIONS) / (sat - dz);
        scaled = delta < 0 ? -mag : mag;
    }

    lCenter = lMin + (lMax - lMin) / 2;
    span = lMax - lMin;
    return (LONG)(lCenter + (scaled * span) / (2 * (int64_t)RANGEDIVISIONS));
}

static BOOL resolve_axis_index(const DI8_DEVICE *dev, DWORD dwObj, DWORD dwHow, uint32_t *outIdx) {
    uint32_t idx;
    if (outIdx == NULL || dev == NULL) {
        return FALSE;
    }
    if (dwHow == DIPH_BYOFFSET) {
        if ((dwObj % 4u) != 0u) {
            return FALSE;
        }
        idx = dwObj / 4u;
        if (dev->devClass == DI8DEVCLASS_POINTER && idx < 3u) {
            *outIdx = idx;
            return TRUE;
        }
        if (dev->devClass == DI8DEVCLASS_GAMECTRL && idx < DI8_MAX_JOY_AXES) {
            *outIdx = idx;
            return TRUE;
        }
        return FALSE;
    }
    if (dwHow == DIPH_BYID) {
        /* Axis instance is stored in bits 8..23 (DIDFT_GETINSTANCE). */
        if ((dwObj & DIDFT_AXIS) == 0u) {
            return FALSE;
        }
        idx = (dwObj >> 8) & 0xFFFFu;
        if (dev->devClass == DI8DEVCLASS_POINTER && idx < 3u) {
            *outIdx = idx;
            return TRUE;
        }
        if (dev->devClass == DI8DEVCLASS_GAMECTRL && idx < DI8_MAX_JOY_AXES) {
            *outIdx = idx;
            return TRUE;
        }
        return FALSE;
    }
    return FALSE;
}

static HRESULT map_semantic_to_device(
    const DI8_DEVICE *dev,
    DWORD dwSemantic,
    DWORD *outOfs,
    DWORD *outObjId
) {
    DWORD semClass = dwSemantic & DISEM_CLASS_MASK;
    DWORD semType = dwSemantic & DISEM_TYPE_MASK;
    DWORD semIdx = dwSemantic & DISEM_INDEX_MASK;

    if (outOfs == NULL || outObjId == NULL || dev == NULL) {
        return DIERR_INVALIDPARAM;
    }

    if (dev->devClass == DI8DEVCLASS_KEYBOARD) {
        if (semClass == DISEM_KEYBOARD && semIdx < DI8_MAX_KBD_KEYS) {
            *outOfs = semIdx;
            *outObjId = DIDFT_PSHBUTTON | DIDFT_MAKEINSTANCE(semIdx);
            return DI_OK;
        }
        return DIERR_OBJECTNOTFOUND;
    }

    if (dev->devClass == DI8DEVCLASS_POINTER) {
        if (semClass == DISEM_MOUSE) {
            if (semType == DISEM_TYPE_AXIS && semIdx < 3u) {
                *outOfs = semIdx * 4u;
                *outObjId = DIDFT_AXIS | DIDFT_MAKEINSTANCE(semIdx);
                return DI_OK;
            }
            if (semType == DISEM_TYPE_BUTTON && semIdx < DI8_MAX_MOUSE_BUTTONS) {
                *outOfs = DIMOFS_BUTTON0 + semIdx;
                *outObjId = DIDFT_PSHBUTTON | DIDFT_MAKEINSTANCE(semIdx);
                return DI_OK;
            }
        }
        return DIERR_OBJECTNOTFOUND;
    }

    if (dev->devClass == DI8DEVCLASS_GAMECTRL) {
        if (semType == DISEM_TYPE_AXIS && semIdx < DI8_MAX_JOY_AXES) {
            *outOfs = semIdx * 4u;
            *outObjId = DIDFT_AXIS | DIDFT_MAKEINSTANCE(semIdx);
            return DI_OK;
        }
        if (semType == DISEM_TYPE_POV && semIdx < DI8_MAX_JOY_POVS) {
            *outOfs = DIJOFS_POV0 + semIdx * 4u;
            *outObjId = DIDFT_POV | DIDFT_MAKEINSTANCE(semIdx);
            return DI_OK;
        }
        if (semType == DISEM_TYPE_BUTTON && semIdx < DI8_MAX_JOY_BUTTONS) {
            *outOfs = DIJOFS_BUTTON0 + semIdx;
            *outObjId = DIDFT_PSHBUTTON | DIDFT_MAKEINSTANCE(semIdx);
            return DI_OK;
        }
        return DIERR_OBJECTNOTFOUND;
    }

    return DIERR_OBJECTNOTFOUND;
}

/* ---- Exported pool, scratch, and size query APIs ---- */

WASM_EXPORT BYTE *di8_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT DWORD di8_scratch_size(void) {
    return DI8_SCRATCH_SIZE;
}

WASM_EXPORT void di8_reset_all(void) {
    di8_memzero(g_interfaces, (uint32_t)sizeof(g_interfaces));
    di8_memzero(g_devices, (uint32_t)sizeof(g_devices));
    di8_memzero(g_scratch, (uint32_t)sizeof(g_scratch));
    g_foreground_hwnd = 1u;
    g_next_sequence = 1u;
}

WASM_EXPORT DWORD di8_sizeof_dideviceobjectdata(void) {
    return (DWORD)sizeof(DIDEVICEOBJECTDATA);
}

WASM_EXPORT DWORD di8_sizeof_dimousestate(void) {
    return (DWORD)sizeof(DIMOUSESTATE);
}

WASM_EXPORT DWORD di8_sizeof_dimousestate2(void) {
    return (DWORD)sizeof(DIMOUSESTATE2);
}

WASM_EXPORT DWORD di8_sizeof_dijoystate(void) {
    return (DWORD)sizeof(DIJOYSTATE);
}

WASM_EXPORT DWORD di8_sizeof_dijoystate2(void) {
    return (DWORD)sizeof(DIJOYSTATE2);
}

WASM_EXPORT DWORD di8_sizeof_diaction(void) {
    return (DWORD)sizeof(DIACTION);
}

WASM_EXPORT DWORD di8_sizeof_diactionformat_header(void) {
    return (DWORD)sizeof(DIACTIONFORMAT_HEADER);
}

WASM_EXPORT DWORD di8_sizeof_enum_record(void) {
    return (DWORD)sizeof(DI8_ENUM_RECORD);
}

WASM_EXPORT DWORD di8_next_sequence(void) {
    return next_seq_internal();
}

WASM_EXPORT LONG di8_sequence_compare(DWORD seq1, DWORD seq2) {
    return (LONG)(seq1 - seq2);
}

WASM_EXPORT HRESULT di8_get_guid(DWORD guid_kind, BYTE *out_guid) {
    const DI8_GUID *src = NULL;
    if (out_guid == NULL) {
        return DIERR_INVALIDPARAM;
    }
    switch (guid_kind) {
        case DI8_GUID_MOUSE:              src = &kGUID_SysMouse; break;
        case DI8_GUID_KEYBOARD:           src = &kGUID_SysKeyboard; break;
        case DI8_GUID_JOYSTICK:           src = &kGUID_Joystick; break;
        case DI8_GUID_IID_IDIRECTINPUT8A: src = &kIID_IDirectInput8A; break;
        case DI8_GUID_IID_IDIRECTINPUT8W: src = &kIID_IDirectInput8W; break;
        default:                          return DIERR_INVALIDPARAM;
    }
    di8_memcpy(out_guid, src, 16u);
    return DI_OK;
}

WASM_EXPORT DWORD di8_match_guid(const BYTE *guid_bytes) {
    const DI8_GUID *g = (const DI8_GUID *)guid_bytes;
    if (g == NULL) {
        return DI8_GUID_UNKNOWN;
    }
    if (di8_guid_equal(g, &kGUID_SysMouse)) {
        return DI8_GUID_MOUSE;
    }
    if (di8_guid_equal(g, &kGUID_SysKeyboard)) {
        return DI8_GUID_KEYBOARD;
    }
    if (di8_guid_equal(g, &kGUID_Joystick)) {
        return DI8_GUID_JOYSTICK;
    }
    if (di8_guid_equal(g, &kIID_IDirectInput8A)) {
        return DI8_GUID_IID_IDIRECTINPUT8A;
    }
    if (di8_guid_equal(g, &kIID_IDirectInput8W)) {
        return DI8_GUID_IID_IDIRECTINPUT8W;
    }
    return DI8_GUID_UNKNOWN;
}

/* ---- DirectInput8Create & IDirectInput8 ---- */

WASM_EXPORT HRESULT DirectInput8Create(
    DWORD hinst,
    DWORD dwVersion,
    const BYTE *riidltf,
    int32_t *out_di_handle,
    DWORD punkOuter
) {
    DWORD guidKind;
    uint32_t i;

    (void)hinst;
    if (out_di_handle == NULL || riidltf == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (punkOuter != 0u) {
        return DIERR_NOAGGREGATION;
    }
    if (dwVersion < DIRECTINPUT_VERSION) {
        return DIERR_OLDDIRECTINPUTVERSION;
    }
    if (dwVersion > DIRECTINPUT_VERSION) {
        return DIERR_BETADIRECTINPUTVERSION;
    }

    guidKind = di8_match_guid(riidltf);
    if (guidKind != DI8_GUID_IID_IDIRECTINPUT8A &&
        guidKind != DI8_GUID_IID_IDIRECTINPUT8W) {
        return DIERR_NOINTERFACE;
    }

    for (i = 0u; i < DI8_MAX_INTERFACES; i++) {
        if (!g_interfaces[i].used) {
            g_interfaces[i].used = TRUE;
            g_interfaces[i].refCount = 1u;
            g_interfaces[i].dwVersion = dwVersion;
            g_interfaces[i].unicode = (guidKind == DI8_GUID_IID_IDIRECTINPUT8W);
            *out_di_handle = (int32_t)i;
            return DI_OK;
        }
    }
    return DIERR_OUTOFMEMORY;
}

WASM_EXPORT HRESULT di8_release_interface(int32_t di_handle) {
    DI8_INTERFACE *iface = get_iface(di_handle);
    if (iface == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (iface->refCount > 0u) {
        iface->refCount--;
    }
    if (iface->refCount == 0u) {
        di8_memzero(iface, (uint32_t)sizeof(*iface));
    }
    return DI_OK;
}

WASM_EXPORT DWORD di8_get_interface_count(void) {
    DWORD count = 0u;
    uint32_t i;
    for (i = 0u; i < DI8_MAX_INTERFACES; i++) {
        if (g_interfaces[i].used) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT HRESULT di8_enum_devices(
    int32_t di_handle,
    DWORD dwDevType,
    DWORD dwFlags,
    DI8_ENUM_RECORD *out_records,
    DWORD max_records,
    DWORD *out_count
) {
    DI8_INTERFACE *iface = get_iface(di_handle);
    DWORD written = 0u;
    DWORD classFilter;
    BOOL match;

    if (iface == NULL || out_count == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (max_records > 0u && out_records == NULL) {
        return DIERR_INVALIDPARAM;
    }

    /* Validate devType: class (0..4) or specific DI8DEVTYPE_*. */
    classFilter = dwDevType & 0xFFu;
    if (classFilter > DI8DEVCLASS_GAMECTRL &&
        classFilter != DI8DEVTYPE_DEVICE &&
        classFilter != DI8DEVTYPE_MOUSE &&
        classFilter != DI8DEVTYPE_KEYBOARD &&
        classFilter != DI8DEVTYPE_JOYSTICK &&
        classFilter != DI8DEVTYPE_GAMEPAD) {
        return DIERR_INVALIDPARAM;
    }

    /* Force-feedback-only filter excludes our non-FFB baseline HID devices. */
    if ((dwFlags & DIEDFL_FORCEFEEDBACK) != 0u) {
        *out_count = 0u;
        return DI_OK;
    }

    /* 1. Keyboard */
    match = (classFilter == DI8DEVCLASS_ALL ||
             classFilter == DI8DEVCLASS_KEYBOARD ||
             classFilter == DI8DEVTYPE_KEYBOARD);
    if (match && written < max_records) {
        DI8_ENUM_RECORD *rec = &out_records[written++];
        di8_memzero(rec, (uint32_t)sizeof(*rec));
        rec->guidInstance = kGUID_SysKeyboard;
        rec->guidProduct = kGUID_SysKeyboard;
        rec->dwDevType = DI8DEVTYPE_KEYBOARD | (DI8DEVTYPEKEYBOARD_PCENH << 8);
        rec->dwDevClass = DI8DEVCLASS_KEYBOARD;
        rec->dwFlags = DIEDFL_ATTACHEDONLY;
        di8_copy_ascii(rec->szInstanceName, 32u, "Keyboard");
    }

    /* 2. Mouse */
    match = (classFilter == DI8DEVCLASS_ALL ||
             classFilter == DI8DEVCLASS_POINTER ||
             classFilter == DI8DEVTYPE_MOUSE);
    if (match && written < max_records) {
        DI8_ENUM_RECORD *rec = &out_records[written++];
        di8_memzero(rec, (uint32_t)sizeof(*rec));
        rec->guidInstance = kGUID_SysMouse;
        rec->guidProduct = kGUID_SysMouse;
        rec->dwDevType = DI8DEVTYPE_MOUSE | (DI8DEVTYPEMOUSE_TRADITIONAL << 8);
        rec->dwDevClass = DI8DEVCLASS_POINTER;
        rec->dwFlags = DIEDFL_ATTACHEDONLY;
        di8_copy_ascii(rec->szInstanceName, 32u, "Mouse");
    }

    /* 3. Joystick / Game controller */
    match = (classFilter == DI8DEVCLASS_ALL ||
             classFilter == DI8DEVCLASS_GAMECTRL ||
             classFilter == DI8DEVTYPE_JOYSTICK ||
             classFilter == DI8DEVTYPE_GAMEPAD);
    if (match && written < max_records) {
        DI8_ENUM_RECORD *rec = &out_records[written++];
        di8_memzero(rec, (uint32_t)sizeof(*rec));
        rec->guidInstance = kGUID_Joystick;
        rec->guidProduct = kGUID_Joystick;
        rec->dwDevType = DI8DEVTYPE_JOYSTICK | (DI8DEVTYPEJOYSTICK_STANDARD << 8);
        rec->dwDevClass = DI8DEVCLASS_GAMECTRL;
        rec->dwFlags = DIEDFL_ATTACHEDONLY;
        di8_copy_ascii(rec->szInstanceName, 32u, "Joystick");
    }

    *out_count = written;
    return DI_OK;
}

WASM_EXPORT HRESULT di8_get_device_status(int32_t di_handle, const BYTE *rguid) {
    DWORD kind;
    if (get_iface(di_handle) == NULL || rguid == NULL) {
        return DIERR_INVALIDPARAM;
    }
    kind = di8_match_guid(rguid);
    if (kind == DI8_GUID_KEYBOARD || kind == DI8_GUID_MOUSE || kind == DI8_GUID_JOYSTICK) {
        return DI_OK;
    }
    return DIERR_NOTFOUND;
}

static HRESULT create_device_internal(
    int32_t di_handle,
    DWORD devClass,
    DWORD devType,
    const DI8_GUID *guid,
    int32_t *out_dev_handle
) {
    uint32_t i;
    if (get_iface(di_handle) == NULL || out_dev_handle == NULL) {
        return DIERR_INVALIDPARAM;
    }
    for (i = 0u; i < DI8_MAX_DEVICES; i++) {
        if (!g_devices[i].used) {
            DI8_DEVICE *dev = &g_devices[i];
            di8_memzero(dev, (uint32_t)sizeof(*dev));
            dev->used = TRUE;
            dev->refCount = 1u;
            dev->ownerInterface = di_handle;
            dev->devClass = devClass;
            dev->devType = devType;
            dev->guidInstance = *guid;
            dev->attached = TRUE;
            dev->axisMode = (devClass == DI8DEVCLASS_POINTER)
                ? DIPROPAXISMODE_REL
                : DIPROPAXISMODE_ABS;
            dev->autoCenter = DIPROPAUTOCENTER_ON;
            dev->ffGain = RANGEDIVISIONS;
            init_default_axes(dev);
            *out_dev_handle = (int32_t)i;
            return DI_OK;
        }
    }
    return DIERR_OUTOFMEMORY;
}

WASM_EXPORT HRESULT di8_create_device(
    int32_t di_handle,
    const BYTE *rguid,
    int32_t *out_dev_handle,
    DWORD punkOuter
) {
    DWORD kind;
    if (rguid == NULL || out_dev_handle == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (punkOuter != 0u) {
        return DIERR_NOAGGREGATION;
    }
    kind = di8_match_guid(rguid);
    if (kind == DI8_GUID_KEYBOARD) {
        return create_device_internal(
            di_handle, DI8DEVCLASS_KEYBOARD,
            DI8DEVTYPE_KEYBOARD | (DI8DEVTYPEKEYBOARD_PCENH << 8),
            &kGUID_SysKeyboard, out_dev_handle
        );
    }
    if (kind == DI8_GUID_MOUSE) {
        return create_device_internal(
            di_handle, DI8DEVCLASS_POINTER,
            DI8DEVTYPE_MOUSE | (DI8DEVTYPEMOUSE_TRADITIONAL << 8),
            &kGUID_SysMouse, out_dev_handle
        );
    }
    if (kind == DI8_GUID_JOYSTICK) {
        return create_device_internal(
            di_handle, DI8DEVCLASS_GAMECTRL,
            DI8DEVTYPE_JOYSTICK | (DI8DEVTYPEJOYSTICK_STANDARD << 8),
            &kGUID_Joystick, out_dev_handle
        );
    }
    return DIERR_NOTFOUND;
}

WASM_EXPORT HRESULT di8_release_device(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->refCount > 0u) {
        dev->refCount--;
    }
    if (dev->refCount == 0u) {
        di8_memzero(dev, (uint32_t)sizeof(*dev));
    }
    return DI_OK;
}

WASM_EXPORT DWORD di8_get_device_count(void) {
    DWORD count = 0u;
    uint32_t i;
    for (i = 0u; i < DI8_MAX_DEVICES; i++) {
        if (g_devices[i].used) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT DWORD di8_get_device_class(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    return dev != NULL ? dev->devClass : 0u;
}

WASM_EXPORT DWORD di8_get_device_type(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    return dev != NULL ? dev->devType : 0u;
}

WASM_EXPORT BOOL di8_is_acquired(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    return dev != NULL ? dev->acquired : FALSE;
}

WASM_EXPORT DWORD di8_get_coop_level(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    return dev != NULL ? dev->coopFlags : 0u;
}

WASM_EXPORT DWORD di8_get_data_format(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    return dev != NULL ? dev->dataFormat : DI8_FMT_NONE;
}

WASM_EXPORT void di8_set_foreground_hwnd(HWND_ID hwnd) {
    uint32_t i;
    g_foreground_hwnd = hwnd;
    /* DirectInput unacquires foreground devices when another window takes focus. */
    for (i = 0u; i < DI8_MAX_DEVICES; i++) {
        DI8_DEVICE *dev = &g_devices[i];
        if (dev->used && dev->acquired &&
            (dev->coopFlags & DISCL_FOREGROUND) != 0u &&
            dev->coopHwnd != hwnd) {
            dev->acquired = FALSE;
            dev->inputLost = TRUE;
        }
    }
}

WASM_EXPORT HRESULT di8_set_device_attached(int32_t dev_handle, BOOL attached) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    dev->attached = attached ? TRUE : FALSE;
    if (!dev->attached) {
        dev->acquired = FALSE;
        dev->inputLost = TRUE;
    }
    return DI_OK;
}

WASM_EXPORT HRESULT di8_set_input_lost(int32_t dev_handle, BOOL lost) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    dev->inputLost = lost ? TRUE : FALSE;
    if (dev->inputLost) {
        dev->acquired = FALSE;
    }
    return DI_OK;
}

/* ---- DataFormat / CooperativeLevel / Acquire / Unacquire ---- */

WASM_EXPORT HRESULT di8_set_data_format(int32_t dev_handle, DWORD format_id) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->acquired) {
        return DIERR_ACQUIRED;
    }

    switch (format_id) {
        case DI8_FMT_KEYBOARD:
            if (dev->devClass != DI8DEVCLASS_KEYBOARD) {
                return DIERR_INVALIDPARAM;
            }
            dev->dataFormat = DI8_FMT_KEYBOARD;
            dev->dataSize = 256u;
            return DI_OK;
        case DI8_FMT_MOUSE:
            if (dev->devClass != DI8DEVCLASS_POINTER) {
                return DIERR_INVALIDPARAM;
            }
            dev->dataFormat = DI8_FMT_MOUSE;
            dev->dataSize = (DWORD)sizeof(DIMOUSESTATE);
            return DI_OK;
        case DI8_FMT_MOUSE2:
            if (dev->devClass != DI8DEVCLASS_POINTER) {
                return DIERR_INVALIDPARAM;
            }
            dev->dataFormat = DI8_FMT_MOUSE2;
            dev->dataSize = (DWORD)sizeof(DIMOUSESTATE2);
            return DI_OK;
        case DI8_FMT_JOYSTICK:
            if (dev->devClass != DI8DEVCLASS_GAMECTRL) {
                return DIERR_INVALIDPARAM;
            }
            dev->dataFormat = DI8_FMT_JOYSTICK;
            dev->dataSize = (DWORD)sizeof(DIJOYSTATE);
            return DI_OK;
        case DI8_FMT_JOYSTICK2:
            if (dev->devClass != DI8DEVCLASS_GAMECTRL) {
                return DIERR_INVALIDPARAM;
            }
            dev->dataFormat = DI8_FMT_JOYSTICK2;
            dev->dataSize = (DWORD)sizeof(DIJOYSTATE2);
            return DI_OK;
        default:
            return DIERR_INVALIDPARAM;
    }
}

WASM_EXPORT HRESULT di8_set_data_format_struct(
    int32_t dev_handle,
    DWORD cbSize,
    DWORD cbObjSize,
    DWORD dwFlags,
    DWORD dwDataSize,
    DWORD dwNumObjs
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->acquired) {
        return DIERR_ACQUIRED;
    }
    /* DIDATAFORMAT is 24 bytes and DIOBJECTDATAFORMAT is 16 bytes on ILP32. */
    if (cbSize != 24u || cbObjSize != 16u || dwNumObjs == 0u) {
        return DIERR_INVALIDPARAM;
    }
    if ((dwFlags & ~DIDF_VALID_MASK) != 0u) {
        return DIERR_INVALIDPARAM;
    }
    if ((dwFlags & DIDF_ABSAXIS) != 0u && (dwFlags & DIDF_RELAXIS) != 0u) {
        return DIERR_INVALIDPARAM;
    }
    if ((dwFlags & DIDF_ABSAXIS) != 0u) {
        dev->axisMode = DIPROPAXISMODE_ABS;
    } else if ((dwFlags & DIDF_RELAXIS) != 0u) {
        dev->axisMode = DIPROPAXISMODE_REL;
    }

    if (dev->devClass == DI8DEVCLASS_KEYBOARD && dwDataSize == 256u) {
        dev->dataFormat = DI8_FMT_KEYBOARD;
        dev->dataSize = 256u;
        return DI_OK;
    }
    if (dev->devClass == DI8DEVCLASS_POINTER) {
        if (dwDataSize == (DWORD)sizeof(DIMOUSESTATE)) {
            dev->dataFormat = DI8_FMT_MOUSE;
            dev->dataSize = dwDataSize;
            return DI_OK;
        }
        if (dwDataSize == (DWORD)sizeof(DIMOUSESTATE2)) {
            dev->dataFormat = DI8_FMT_MOUSE2;
            dev->dataSize = dwDataSize;
            return DI_OK;
        }
    }
    if (dev->devClass == DI8DEVCLASS_GAMECTRL) {
        if (dwDataSize == (DWORD)sizeof(DIJOYSTATE)) {
            dev->dataFormat = DI8_FMT_JOYSTICK;
            dev->dataSize = dwDataSize;
            return DI_OK;
        }
        if (dwDataSize == (DWORD)sizeof(DIJOYSTATE2)) {
            dev->dataFormat = DI8_FMT_JOYSTICK2;
            dev->dataSize = dwDataSize;
            return DI_OK;
        }
    }
    return DIERR_INVALIDPARAM;
}

WASM_EXPORT HRESULT di8_set_cooperative_level(
    int32_t dev_handle,
    HWND_ID hwnd,
    DWORD flags
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    BOOL excl;
    BOOL nonexcl;
    BOOL fg;
    BOOL bg;

    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->acquired) {
        return DIERR_ACQUIRED;
    }
    if ((flags & ~DISCL_VALID_MASK) != 0u) {
        return DIERR_INVALIDPARAM;
    }

    excl = (flags & DISCL_EXCLUSIVE) != 0u;
    nonexcl = (flags & DISCL_NONEXCLUSIVE) != 0u;
    fg = (flags & DISCL_FOREGROUND) != 0u;
    bg = (flags & DISCL_BACKGROUND) != 0u;

    if (excl == nonexcl || fg == bg) {
        return DIERR_INVALIDPARAM;
    }
    /* DISCL_NOWINKEY is invalid with DISCL_BACKGROUND on DirectInput 8. */
    if ((flags & DISCL_NOWINKEY) != 0u && bg) {
        return DIERR_INVALIDPARAM;
    }
    /* Foreground mode requires a valid window handle. */
    if (fg && hwnd == 0u) {
        return DIERR_INVALIDPARAM;
    }
    /* Background + Exclusive is disallowed for keyboard and mouse. */
    if (bg && excl &&
        (dev->devClass == DI8DEVCLASS_KEYBOARD || dev->devClass == DI8DEVCLASS_POINTER)) {
        return DIERR_INVALIDPARAM;
    }

    dev->coopHwnd = hwnd;
    dev->coopFlags = flags;
    return DI_OK;
}

WASM_EXPORT HRESULT di8_acquire(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    uint32_t i;

    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->dataFormat == DI8_FMT_NONE) {
        return DIERR_INVALIDPARAM;
    }
    if (!dev->attached) {
        return DIERR_NOTFOUND;
    }
    if (dev->acquired) {
        return DI_NOEFFECT;
    }
    if ((dev->coopFlags & DISCL_FOREGROUND) != 0u &&
        dev->coopHwnd != g_foreground_hwnd) {
        return DIERR_OTHERAPPHASPRIO;
    }
    if ((dev->coopFlags & DISCL_EXCLUSIVE) != 0u) {
        for (i = 0u; i < DI8_MAX_DEVICES; i++) {
            DI8_DEVICE *other = &g_devices[i];
            if (other != dev && other->used && other->acquired &&
                other->devClass == dev->devClass &&
                (other->coopFlags & DISCL_EXCLUSIVE) != 0u &&
                other->coopHwnd != dev->coopHwnd) {
                return DIERR_OTHERAPPHASPRIO;
            }
        }
    }

    dev->inputLost = FALSE;
    dev->acquired = TRUE;
    return DI_OK;
}

WASM_EXPORT HRESULT di8_unacquire(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (!dev->acquired) {
        return DI_NOEFFECT;
    }
    dev->acquired = FALSE;
    return DI_OK;
}

WASM_EXPORT HRESULT di8_poll(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->inputLost) {
        return DIERR_INPUTLOST;
    }
    if (!dev->acquired) {
        return DIERR_NOTACQUIRED;
    }
    return dev->devClass == DI8DEVCLASS_GAMECTRL ? DI_OK : DI_NOEFFECT;
}

/* ---- Properties (DIPROPRANGE, DIPROPDEADZONE, DIPROPSATURATION, DIPROPBUFFERSIZE) ---- */

WASM_EXPORT HRESULT di8_set_property(
    int32_t dev_handle,
    DWORD prop_id,
    const DIPROPHEADER *pdiph
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    uint32_t axisIdx = 0u;

    if (dev == NULL || pdiph == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (pdiph->dwHeaderSize != (DWORD)sizeof(DIPROPHEADER)) {
        return DIERR_INVALIDPARAM;
    }

    switch (prop_id) {
        case DIPROP_BUFFERSIZE: {
            const DIPROPDWORD *p = (const DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD) ||
                p->diph.dwHow != DIPH_DEVICE) {
                return DIERR_INVALIDPARAM;
            }
            if (dev->acquired) {
                return DIERR_ACQUIRED;
            }
            if (p->dwData > DI8_MAX_RING_EVENTS) {
                dev->bufferSize = DI8_MAX_RING_EVENTS;
                dev->bufHead = 0u;
                dev->bufTail = 0u;
                dev->bufCount = 0u;
                dev->bufOverflow = FALSE;
                return DI_PROPNOEFFECT;
            }
            dev->bufferSize = p->dwData;
            dev->bufHead = 0u;
            dev->bufTail = 0u;
            dev->bufCount = 0u;
            dev->bufOverflow = FALSE;
            return DI_OK;
        }
        case DIPROP_AXISMODE: {
            const DIPROPDWORD *p = (const DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD) ||
                p->diph.dwHow != DIPH_DEVICE) {
                return DIERR_INVALIDPARAM;
            }
            if (dev->acquired) {
                return DIERR_ACQUIRED;
            }
            if (p->dwData != DIPROPAXISMODE_ABS && p->dwData != DIPROPAXISMODE_REL) {
                return DIERR_INVALIDPARAM;
            }
            dev->axisMode = p->dwData;
            return DI_OK;
        }
        case DIPROP_RANGE: {
            const DIPROPRANGE *p = (const DIPROPRANGE *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPRANGE)) {
                return DIERR_INVALIDPARAM;
            }
            if (p->lMin > p->lMax) {
                return DIERR_INVALIDPARAM;
            }
            if (p->diph.dwHow == DIPH_DEVICE) {
                uint32_t i;
                for (i = 0u; i < DI8_MAX_JOY_AXES; i++) {
                    dev->axes[i].lMin = p->lMin;
                    dev->axes[i].lMax = p->lMax;
                    dev->joyCookedAxes[i] = cook_axis_internal(&dev->axes[i], dev->joyRawAxes[i]);
                }
                return DI_OK;
            }
            if (!resolve_axis_index(dev, p->diph.dwObj, p->diph.dwHow, &axisIdx)) {
                return DIERR_OBJECTNOTFOUND;
            }
            dev->axes[axisIdx].lMin = p->lMin;
            dev->axes[axisIdx].lMax = p->lMax;
            dev->joyCookedAxes[axisIdx] = cook_axis_internal(&dev->axes[axisIdx], dev->joyRawAxes[axisIdx]);
            return DI_OK;
        }
        case DIPROP_DEADZONE: {
            const DIPROPDWORD *p = (const DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD)) {
                return DIERR_INVALIDPARAM;
            }
            if (p->dwData > RANGEDIVISIONS) {
                return DIERR_INVALIDPARAM;
            }
            if (p->diph.dwHow == DIPH_DEVICE) {
                uint32_t i;
                for (i = 0u; i < DI8_MAX_JOY_AXES; i++) {
                    dev->axes[i].dwDeadzone = p->dwData;
                    dev->joyCookedAxes[i] = cook_axis_internal(&dev->axes[i], dev->joyRawAxes[i]);
                }
                return DI_OK;
            }
            if (!resolve_axis_index(dev, p->diph.dwObj, p->diph.dwHow, &axisIdx)) {
                return DIERR_OBJECTNOTFOUND;
            }
            dev->axes[axisIdx].dwDeadzone = p->dwData;
            dev->joyCookedAxes[axisIdx] = cook_axis_internal(&dev->axes[axisIdx], dev->joyRawAxes[axisIdx]);
            return DI_OK;
        }
        case DIPROP_SATURATION: {
            const DIPROPDWORD *p = (const DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD)) {
                return DIERR_INVALIDPARAM;
            }
            if (p->dwData > RANGEDIVISIONS) {
                return DIERR_INVALIDPARAM;
            }
            if (p->diph.dwHow == DIPH_DEVICE) {
                uint32_t i;
                for (i = 0u; i < DI8_MAX_JOY_AXES; i++) {
                    dev->axes[i].dwSaturation = p->dwData;
                    dev->joyCookedAxes[i] = cook_axis_internal(&dev->axes[i], dev->joyRawAxes[i]);
                }
                return DI_OK;
            }
            if (!resolve_axis_index(dev, p->diph.dwObj, p->diph.dwHow, &axisIdx)) {
                return DIERR_OBJECTNOTFOUND;
            }
            dev->axes[axisIdx].dwSaturation = p->dwData;
            dev->joyCookedAxes[axisIdx] = cook_axis_internal(&dev->axes[axisIdx], dev->joyRawAxes[axisIdx]);
            return DI_OK;
        }
        case DIPROP_CALIBRATIONMODE: {
            const DIPROPDWORD *p = (const DIPROPDWORD *)pdiph;
            BOOL rawMode;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD)) {
                return DIERR_INVALIDPARAM;
            }
            if (p->dwData != DIPROPCALIBRATIONMODE_COOKED &&
                p->dwData != DIPROPCALIBRATIONMODE_RAW) {
                return DIERR_INVALIDPARAM;
            }
            rawMode = (p->dwData == DIPROPCALIBRATIONMODE_RAW);
            if (p->diph.dwHow == DIPH_DEVICE) {
                uint32_t i;
                for (i = 0u; i < DI8_MAX_JOY_AXES; i++) {
                    dev->axes[i].rawMode = rawMode;
                    dev->joyCookedAxes[i] = cook_axis_internal(&dev->axes[i], dev->joyRawAxes[i]);
                }
                return DI_OK;
            }
            if (!resolve_axis_index(dev, p->diph.dwObj, p->diph.dwHow, &axisIdx)) {
                return DIERR_OBJECTNOTFOUND;
            }
            dev->axes[axisIdx].rawMode = rawMode;
            dev->joyCookedAxes[axisIdx] = cook_axis_internal(&dev->axes[axisIdx], dev->joyRawAxes[axisIdx]);
            return DI_OK;
        }
        case DIPROP_AUTOCENTER: {
            const DIPROPDWORD *p = (const DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD) ||
                p->diph.dwHow != DIPH_DEVICE) {
                return DIERR_INVALIDPARAM;
            }
            if (p->dwData != DIPROPAUTOCENTER_OFF && p->dwData != DIPROPAUTOCENTER_ON) {
                return DIERR_INVALIDPARAM;
            }
            dev->autoCenter = p->dwData;
            return DI_OK;
        }
        case DIPROP_FFGAIN: {
            const DIPROPDWORD *p = (const DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD) ||
                p->diph.dwHow != DIPH_DEVICE) {
                return DIERR_INVALIDPARAM;
            }
            if (p->dwData > RANGEDIVISIONS) {
                return DIERR_INVALIDPARAM;
            }
            dev->ffGain = p->dwData;
            return DI_OK;
        }
        default:
            return DIERR_UNSUPPORTED;
    }
}

WASM_EXPORT HRESULT di8_get_property(
    int32_t dev_handle,
    DWORD prop_id,
    DIPROPHEADER *pdiph
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    uint32_t axisIdx = 0u;

    if (dev == NULL || pdiph == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (pdiph->dwHeaderSize != (DWORD)sizeof(DIPROPHEADER)) {
        return DIERR_INVALIDPARAM;
    }

    switch (prop_id) {
        case DIPROP_BUFFERSIZE: {
            DIPROPDWORD *p = (DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD) ||
                p->diph.dwHow != DIPH_DEVICE) {
                return DIERR_INVALIDPARAM;
            }
            p->dwData = dev->bufferSize;
            return DI_OK;
        }
        case DIPROP_AXISMODE: {
            DIPROPDWORD *p = (DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD) ||
                p->diph.dwHow != DIPH_DEVICE) {
                return DIERR_INVALIDPARAM;
            }
            p->dwData = dev->axisMode;
            return DI_OK;
        }
        case DIPROP_RANGE: {
            DIPROPRANGE *p = (DIPROPRANGE *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPRANGE)) {
                return DIERR_INVALIDPARAM;
            }
            if (p->diph.dwHow == DIPH_DEVICE) {
                return DIERR_INVALIDPARAM;
            }
            if (!resolve_axis_index(dev, p->diph.dwObj, p->diph.dwHow, &axisIdx)) {
                return DIERR_OBJECTNOTFOUND;
            }
            p->lMin = dev->axes[axisIdx].lMin;
            p->lMax = dev->axes[axisIdx].lMax;
            return DI_OK;
        }
        case DIPROP_DEADZONE: {
            DIPROPDWORD *p = (DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD)) {
                return DIERR_INVALIDPARAM;
            }
            if (p->diph.dwHow == DIPH_DEVICE) {
                p->dwData = dev->axes[0].dwDeadzone;
                return DI_OK;
            }
            if (!resolve_axis_index(dev, p->diph.dwObj, p->diph.dwHow, &axisIdx)) {
                return DIERR_OBJECTNOTFOUND;
            }
            p->dwData = dev->axes[axisIdx].dwDeadzone;
            return DI_OK;
        }
        case DIPROP_SATURATION: {
            DIPROPDWORD *p = (DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD)) {
                return DIERR_INVALIDPARAM;
            }
            if (p->diph.dwHow == DIPH_DEVICE) {
                p->dwData = dev->axes[0].dwSaturation;
                return DI_OK;
            }
            if (!resolve_axis_index(dev, p->diph.dwObj, p->diph.dwHow, &axisIdx)) {
                return DIERR_OBJECTNOTFOUND;
            }
            p->dwData = dev->axes[axisIdx].dwSaturation;
            return DI_OK;
        }
        case DIPROP_GRANULARITY: {
            DIPROPDWORD *p = (DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD)) {
                return DIERR_INVALIDPARAM;
            }
            if (p->diph.dwHow == DIPH_DEVICE) {
                p->dwData = 1u;
                return DI_OK;
            }
            if (!resolve_axis_index(dev, p->diph.dwObj, p->diph.dwHow, &axisIdx)) {
                return DIERR_OBJECTNOTFOUND;
            }
            p->dwData = dev->axes[axisIdx].dwGranularity;
            return DI_OK;
        }
        case DIPROP_CALIBRATIONMODE: {
            DIPROPDWORD *p = (DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD)) {
                return DIERR_INVALIDPARAM;
            }
            if (p->diph.dwHow == DIPH_DEVICE) {
                p->dwData = dev->axes[0].rawMode
                    ? DIPROPCALIBRATIONMODE_RAW
                    : DIPROPCALIBRATIONMODE_COOKED;
                return DI_OK;
            }
            if (!resolve_axis_index(dev, p->diph.dwObj, p->diph.dwHow, &axisIdx)) {
                return DIERR_OBJECTNOTFOUND;
            }
            p->dwData = dev->axes[axisIdx].rawMode
                ? DIPROPCALIBRATIONMODE_RAW
                : DIPROPCALIBRATIONMODE_COOKED;
            return DI_OK;
        }
        case DIPROP_AUTOCENTER: {
            DIPROPDWORD *p = (DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD) ||
                p->diph.dwHow != DIPH_DEVICE) {
                return DIERR_INVALIDPARAM;
            }
            p->dwData = dev->autoCenter;
            return DI_OK;
        }
        case DIPROP_FFGAIN: {
            DIPROPDWORD *p = (DIPROPDWORD *)pdiph;
            if (p->diph.dwSize != (DWORD)sizeof(DIPROPDWORD) ||
                p->diph.dwHow != DIPH_DEVICE) {
                return DIERR_INVALIDPARAM;
            }
            p->dwData = dev->ffGain;
            return DI_OK;
        }
        default:
            return DIERR_UNSUPPORTED;
    }
}

WASM_EXPORT HRESULT di8_set_buffer_size(int32_t dev_handle, DWORD size) {
    DIPROPDWORD p;
    p.diph.dwSize = (DWORD)sizeof(p);
    p.diph.dwHeaderSize = (DWORD)sizeof(DIPROPHEADER);
    p.diph.dwObj = 0u;
    p.diph.dwHow = DIPH_DEVICE;
    p.dwData = size;
    return di8_set_property(dev_handle, DIPROP_BUFFERSIZE, &p.diph);
}

WASM_EXPORT DWORD di8_get_buffer_size(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    return dev != NULL ? dev->bufferSize : 0u;
}

WASM_EXPORT HRESULT di8_set_axis_range(int32_t dev_handle, BYTE axis_idx, LONG lMin, LONG lMax) {
    DIPROPRANGE p;
    p.diph.dwSize = (DWORD)sizeof(p);
    p.diph.dwHeaderSize = (DWORD)sizeof(DIPROPHEADER);
    p.diph.dwObj = (DWORD)axis_idx * 4u;
    p.diph.dwHow = DIPH_BYOFFSET;
    p.lMin = lMin;
    p.lMax = lMax;
    return di8_set_property(dev_handle, DIPROP_RANGE, &p.diph);
}

WASM_EXPORT HRESULT di8_set_axis_deadzone(int32_t dev_handle, BYTE axis_idx, DWORD deadzone) {
    DIPROPDWORD p;
    p.diph.dwSize = (DWORD)sizeof(p);
    p.diph.dwHeaderSize = (DWORD)sizeof(DIPROPHEADER);
    p.diph.dwObj = (DWORD)axis_idx * 4u;
    p.diph.dwHow = DIPH_BYOFFSET;
    p.dwData = deadzone;
    return di8_set_property(dev_handle, DIPROP_DEADZONE, &p.diph);
}

WASM_EXPORT HRESULT di8_set_axis_saturation(int32_t dev_handle, BYTE axis_idx, DWORD saturation) {
    DIPROPDWORD p;
    p.diph.dwSize = (DWORD)sizeof(p);
    p.diph.dwHeaderSize = (DWORD)sizeof(DIPROPHEADER);
    p.diph.dwObj = (DWORD)axis_idx * 4u;
    p.diph.dwHow = DIPH_BYOFFSET;
    p.dwData = saturation;
    return di8_set_property(dev_handle, DIPROP_SATURATION, &p.diph);
}

/* ---- Action map validation and binding (BuildActionMap / SetActionMap) ---- */

WASM_EXPORT HRESULT di8_build_action_map(
    int32_t dev_handle,
    DIACTIONFORMAT_HEADER *lpdiaf,
    DIACTION *actions,
    DWORD flags
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    uint32_t i;
    DWORD mappedCount = 0u;

    if (dev == NULL || lpdiaf == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if ((flags & ~DIDBAM_VALID_MASK) != 0u) {
        return DIERR_INVALIDPARAM;
    }
    if (lpdiaf->dwActionSize != (DWORD)sizeof(DIACTION)) {
        return DIERR_INVALIDPARAM;
    }
    if (lpdiaf->dwNumActions > 0u && actions == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (lpdiaf->dwSize < (DWORD)sizeof(DIACTIONFORMAT_HEADER)) {
        return DIERR_INVALIDPARAM;
    }
    if (lpdiaf->lAxisMax < lpdiaf->lAxisMin) {
        return DIERR_INVALIDPARAM;
    }

    for (i = 0u; i < lpdiaf->dwNumActions; i++) {
        DIACTION *act = &actions[i];
        DWORD ofs = 0u;
        DWORD objId = 0u;
        HRESULT hr;

        if ((act->dwFlags & DIA_APPNOMAP) != 0u) {
            act->dwHow = DIAH_UNMAPPED;
            continue;
        }
        if ((flags & DIDBAM_PRESERVE) != 0u && (act->dwFlags & DIA_APPMAPPED) != 0u) {
            mappedCount++;
            continue;
        }
        if ((flags & DIDBAM_INITIALIZE) != 0u) {
            act->dwFlags &= ~DIA_APPMAPPED;
            act->dwHow = DIAH_UNMAPPED;
            act->dwObjID = 0u;
            di8_memzero(&act->guidInstance, 16u);
        }

        hr = map_semantic_to_device(dev, act->dwSemantic, &ofs, &objId);
        (void)ofs;
        if (hr == DI_OK) {
            act->guidInstance = dev->guidInstance;
            act->dwObjID = objId;
            act->dwFlags |= DIA_APPMAPPED;
            act->dwHow = ((flags & DIDBAM_HWDEFAULTS) != 0u)
                ? DIAH_HWDEFAULT
                : DIAH_APPREQUESTED;
            mappedCount++;
        } else {
            act->dwFlags &= ~DIA_APPMAPPED;
            act->dwHow = DIAH_UNMAPPED;
            act->dwObjID = 0u;
            di8_memzero(&act->guidInstance, 16u);
        }
    }

    return mappedCount > 0u ? DI_OK : DI_NOEFFECT;
}

WASM_EXPORT HRESULT di8_set_action_map(
    int32_t dev_handle,
    const DIACTIONFORMAT_HEADER *lpdiaf,
    const DIACTION *actions,
    DWORD flags
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    uint32_t i;
    DWORD stored = 0u;

    if (dev == NULL || lpdiaf == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if ((flags & ~DIDSAM_VALID_MASK) != 0u) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->acquired) {
        return DIERR_ACQUIRED;
    }
    if (lpdiaf->dwActionSize != (DWORD)sizeof(DIACTION)) {
        return DIERR_INVALIDPARAM;
    }
    if (lpdiaf->dwNumActions > 0u && actions == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (lpdiaf->dwSize < (DWORD)sizeof(DIACTIONFORMAT_HEADER)) {
        return DIERR_INVALIDPARAM;
    }
    if (lpdiaf->dwDataSize == 0u || (lpdiaf->dwDataSize % 4u) != 0u) {
        return DIERR_INVALIDPARAM;
    }
    if (lpdiaf->lAxisMax < lpdiaf->lAxisMin) {
        return DIERR_INVALIDPARAM;
    }

    di8_memzero(dev->mappedActions, (uint32_t)sizeof(dev->mappedActions));
    dev->mappedActionCount = 0u;

    for (i = 0u; i < lpdiaf->dwNumActions && stored < DI8_MAX_MAPPED_ACTIONS; i++) {
        const DIACTION *act = &actions[i];
        DWORD ofs = 0u;
        DWORD objId = 0u;

        if ((act->dwFlags & DIA_APPMAPPED) == 0u || act->dwHow == DIAH_UNMAPPED) {
            continue;
        }
        if (!di8_guid_equal(&act->guidInstance, &dev->guidInstance)) {
            continue;
        }
        if (map_semantic_to_device(dev, act->dwSemantic, &ofs, &objId) != DI_OK) {
            continue;
        }

        dev->mappedActions[stored].active = TRUE;
        dev->mappedActions[stored].dwOfs = ofs;
        dev->mappedActions[stored].dwSemantic = act->dwSemantic;
        dev->mappedActions[stored].dwObjID = objId;
        dev->mappedActions[stored].uAppData = act->uAppData;
        dev->mappedActions[stored].dwHow = act->dwHow;
        stored++;
    }

    dev->mappedActionCount = stored;

    if (lpdiaf->dwBufferSize > 0u) {
        DWORD bufCap = lpdiaf->dwBufferSize;
        if (bufCap > DI8_MAX_RING_EVENTS) {
            bufCap = DI8_MAX_RING_EVENTS;
        }
        dev->bufferSize = bufCap;
        dev->bufHead = 0u;
        dev->bufTail = 0u;
        dev->bufCount = 0u;
        dev->bufOverflow = FALSE;
    }

    if (stored == 0u) {
        return DI_NOEFFECT;
    }
    return ((flags & DIDSAM_FORCESAVE) != 0u) ? DI_OK : DI_OK;
}

WASM_EXPORT DWORD di8_get_mapped_action_count(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    return dev != NULL ? dev->mappedActionCount : 0u;
}

WASM_EXPORT UINT_PTR di8_lookup_action_appdata(int32_t dev_handle, DWORD dwOfs) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL) {
        return 0u;
    }
    return lookup_action_appdata_internal(dev, dwOfs);
}

/* ---- Input injection & GetDeviceState ---- */

WASM_EXPORT HRESULT di8_kbd_set_key(
    int32_t dev_handle,
    BYTE dik,
    BYTE down,
    DWORD timestamp_ms
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    BYTE val = down ? 0x80u : 0x00u;
    if (dev == NULL || dev->devClass != DI8DEVCLASS_KEYBOARD) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->kbdKeys[dik] != val) {
        dev->kbdKeys[dik] = val;
        ring_push_internal(dev, (DWORD)dik, (DWORD)val, timestamp_ms, 0u, TRUE);
    }
    return DI_OK;
}

WASM_EXPORT BYTE di8_kbd_get_key(int32_t dev_handle, BYTE dik) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL || dev->devClass != DI8DEVCLASS_KEYBOARD) {
        return 0u;
    }
    return dev->kbdKeys[dik];
}

WASM_EXPORT HRESULT di8_mouse_move(
    int32_t dev_handle,
    LONG dx,
    LONG dy,
    LONG dz,
    DWORD timestamp_ms
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL || dev->devClass != DI8DEVCLASS_POINTER) {
        return DIERR_INVALIDPARAM;
    }
    dev->mouseX += dx;
    dev->mouseY += dy;
    dev->mouseZ += dz;
    dev->mouseRelX += dx;
    dev->mouseRelY += dy;
    dev->mouseRelZ += dz;

    if (dx != 0) {
        ring_push_internal(
            dev, DIMOFS_X,
            dev->axisMode == DIPROPAXISMODE_REL ? (DWORD)dx : (DWORD)dev->mouseX,
            timestamp_ms, 0u, TRUE
        );
    }
    if (dy != 0) {
        ring_push_internal(
            dev, DIMOFS_Y,
            dev->axisMode == DIPROPAXISMODE_REL ? (DWORD)dy : (DWORD)dev->mouseY,
            timestamp_ms, 0u, TRUE
        );
    }
    if (dz != 0) {
        ring_push_internal(
            dev, DIMOFS_Z,
            dev->axisMode == DIPROPAXISMODE_REL ? (DWORD)dz : (DWORD)dev->mouseZ,
            timestamp_ms, 0u, TRUE
        );
    }
    return DI_OK;
}

WASM_EXPORT HRESULT di8_mouse_set_button(
    int32_t dev_handle,
    BYTE button_idx,
    BYTE down,
    DWORD timestamp_ms
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    BYTE val = down ? 0x80u : 0x00u;
    if (dev == NULL || dev->devClass != DI8DEVCLASS_POINTER ||
        button_idx >= DI8_MAX_MOUSE_BUTTONS) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->mouseButtons[button_idx] != val) {
        dev->mouseButtons[button_idx] = val;
        ring_push_internal(
            dev, DIMOFS_BUTTON0 + (DWORD)button_idx, (DWORD)val,
            timestamp_ms, 0u, TRUE
        );
    }
    return DI_OK;
}

WASM_EXPORT HRESULT di8_joy_set_axis(
    int32_t dev_handle,
    BYTE axis_idx,
    LONG raw_value,
    DWORD timestamp_ms
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    LONG cooked;
    if (dev == NULL || dev->devClass != DI8DEVCLASS_GAMECTRL ||
        axis_idx >= DI8_MAX_JOY_AXES) {
        return DIERR_INVALIDPARAM;
    }
    dev->joyRawAxes[axis_idx] = raw_value;
    cooked = cook_axis_internal(&dev->axes[axis_idx], raw_value);
    if (dev->joyCookedAxes[axis_idx] != cooked) {
        dev->joyCookedAxes[axis_idx] = cooked;
        ring_push_internal(dev, (DWORD)axis_idx * 4u, (DWORD)cooked, timestamp_ms, 0u, TRUE);
    }
    return DI_OK;
}

WASM_EXPORT HRESULT di8_joy_set_pov(
    int32_t dev_handle,
    BYTE pov_idx,
    DWORD pov_value,
    DWORD timestamp_ms
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL || dev->devClass != DI8DEVCLASS_GAMECTRL ||
        pov_idx >= DI8_MAX_JOY_POVS) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->joyPov[pov_idx] != pov_value) {
        dev->joyPov[pov_idx] = pov_value;
        ring_push_internal(
            dev, DIJOFS_POV0 + (DWORD)pov_idx * 4u, pov_value,
            timestamp_ms, 0u, TRUE
        );
    }
    return DI_OK;
}

WASM_EXPORT HRESULT di8_joy_set_button(
    int32_t dev_handle,
    BYTE button_idx,
    BYTE down,
    DWORD timestamp_ms
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    BYTE val = down ? 0x80u : 0x00u;
    if (dev == NULL || dev->devClass != DI8DEVCLASS_GAMECTRL ||
        button_idx >= DI8_MAX_JOY_BUTTONS) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->joyButtons[button_idx] != val) {
        dev->joyButtons[button_idx] = val;
        ring_push_internal(
            dev, DIJOFS_BUTTON0 + (DWORD)button_idx, (DWORD)val,
            timestamp_ms, 0u, TRUE
        );
    }
    return DI_OK;
}

WASM_EXPORT HRESULT di8_get_device_state(
    int32_t dev_handle,
    DWORD cbData,
    BYTE *lpvData
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL || lpvData == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->inputLost) {
        return DIERR_INPUTLOST;
    }
    if (!dev->acquired) {
        return DIERR_NOTACQUIRED;
    }
    if (dev->dataFormat == DI8_FMT_NONE || cbData != dev->dataSize) {
        return DIERR_INVALIDPARAM;
    }

    if (dev->dataFormat == DI8_FMT_KEYBOARD) {
        di8_memcpy(lpvData, dev->kbdKeys, 256u);
        return DI_OK;
    }
    if (dev->dataFormat == DI8_FMT_MOUSE) {
        DIMOUSESTATE ms;
        if (dev->axisMode == DIPROPAXISMODE_REL) {
            ms.lX = dev->mouseRelX;
            ms.lY = dev->mouseRelY;
            ms.lZ = dev->mouseRelZ;
            dev->mouseRelX = 0;
            dev->mouseRelY = 0;
            dev->mouseRelZ = 0;
        } else {
            ms.lX = dev->mouseX;
            ms.lY = dev->mouseY;
            ms.lZ = dev->mouseZ;
        }
        di8_memcpy(ms.rgbButtons, dev->mouseButtons, 4u);
        di8_memcpy(lpvData, &ms, (uint32_t)sizeof(ms));
        return DI_OK;
    }
    if (dev->dataFormat == DI8_FMT_MOUSE2) {
        DIMOUSESTATE2 ms2;
        if (dev->axisMode == DIPROPAXISMODE_REL) {
            ms2.lX = dev->mouseRelX;
            ms2.lY = dev->mouseRelY;
            ms2.lZ = dev->mouseRelZ;
            dev->mouseRelX = 0;
            dev->mouseRelY = 0;
            dev->mouseRelZ = 0;
        } else {
            ms2.lX = dev->mouseX;
            ms2.lY = dev->mouseY;
            ms2.lZ = dev->mouseZ;
        }
        di8_memcpy(ms2.rgbButtons, dev->mouseButtons, 8u);
        di8_memcpy(lpvData, &ms2, (uint32_t)sizeof(ms2));
        return DI_OK;
    }
    if (dev->dataFormat == DI8_FMT_JOYSTICK) {
        DIJOYSTATE js;
        di8_memzero(&js, (uint32_t)sizeof(js));
        js.lX = dev->joyCookedAxes[0];
        js.lY = dev->joyCookedAxes[1];
        js.lZ = dev->joyCookedAxes[2];
        js.lRx = dev->joyCookedAxes[3];
        js.lRy = dev->joyCookedAxes[4];
        js.lRz = dev->joyCookedAxes[5];
        js.rglSlider[0] = dev->joyCookedAxes[6];
        js.rglSlider[1] = dev->joyCookedAxes[7];
        di8_memcpy(js.rgdwPOV, dev->joyPov, (uint32_t)sizeof(js.rgdwPOV));
        di8_memcpy(js.rgbButtons, dev->joyButtons, 32u);
        di8_memcpy(lpvData, &js, (uint32_t)sizeof(js));
        return DI_OK;
    }
    if (dev->dataFormat == DI8_FMT_JOYSTICK2) {
        DIJOYSTATE2 js2;
        di8_memzero(&js2, (uint32_t)sizeof(js2));
        js2.lX = dev->joyCookedAxes[0];
        js2.lY = dev->joyCookedAxes[1];
        js2.lZ = dev->joyCookedAxes[2];
        js2.lRx = dev->joyCookedAxes[3];
        js2.lRy = dev->joyCookedAxes[4];
        js2.lRz = dev->joyCookedAxes[5];
        js2.rglSlider[0] = dev->joyCookedAxes[6];
        js2.rglSlider[1] = dev->joyCookedAxes[7];
        di8_memcpy(js2.rgdwPOV, dev->joyPov, (uint32_t)sizeof(js2.rgdwPOV));
        di8_memcpy(js2.rgbButtons, dev->joyButtons, 128u);
        di8_memcpy(lpvData, &js2, (uint32_t)sizeof(js2));
        return DI_OK;
    }

    return DIERR_INVALIDPARAM;
}

/* ---- Buffered 20-byte DX8 DIDEVICEOBJECTDATA ring APIs ---- */

WASM_EXPORT HRESULT di8_buf_push_event(
    int32_t dev_handle,
    DWORD dwOfs,
    DWORD dwData,
    DWORD timestamp_ms,
    UINT_PTR uAppData
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->bufferSize == 0u) {
        return DIERR_NOTBUFFERED;
    }
    ring_push_internal(dev, dwOfs, dwData, timestamp_ms, uAppData, FALSE);
    return DI_OK;
}

WASM_EXPORT DWORD di8_buf_count(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    return dev != NULL ? dev->bufCount : 0u;
}

WASM_EXPORT BOOL di8_buf_is_overflowed(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    return dev != NULL ? dev->bufOverflow : FALSE;
}

WASM_EXPORT HRESULT di8_buf_flush(int32_t dev_handle) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    if (dev == NULL) {
        return DIERR_INVALIDPARAM;
    }
    dev->bufHead = 0u;
    dev->bufTail = 0u;
    dev->bufCount = 0u;
    dev->bufOverflow = FALSE;
    return DI_OK;
}

WASM_EXPORT HRESULT di8_get_device_data(
    int32_t dev_handle,
    DWORD cbObjectData,
    DIDEVICEOBJECTDATA *rgdod,
    DWORD *pdwInOut,
    DWORD dwFlags
) {
    DI8_DEVICE *dev = get_dev(dev_handle);
    DWORD cap;
    DWORD toCopy;
    DWORD idx;
    DWORD i;
    BOOL peek;
    HRESULT hr;

    if (dev == NULL || pdwInOut == NULL) {
        return DIERR_INVALIDPARAM;
    }
    if ((dwFlags & ~DIGDD_PEEK) != 0u) {
        return DIERR_INVALIDPARAM;
    }
    if (cbObjectData != (DWORD)sizeof(DIDEVICEOBJECTDATA)) {
        return DIERR_INVALIDPARAM;
    }
    if (dev->inputLost) {
        return DIERR_INPUTLOST;
    }
    if (!dev->acquired) {
        return DIERR_NOTACQUIRED;
    }
    if (dev->bufferSize == 0u) {
        return DIERR_NOTBUFFERED;
    }

    cap = dev->bufferSize;
    if (cap > DI8_MAX_RING_EVENTS) {
        cap = DI8_MAX_RING_EVENTS;
    }

    toCopy = *pdwInOut;
    if (toCopy > dev->bufCount) {
        toCopy = dev->bufCount;
    }
    peek = (dwFlags & DIGDD_PEEK) != 0u;

    if (rgdod != NULL && toCopy > 0u) {
        idx = dev->bufTail;
        for (i = 0u; i < toCopy; i++) {
            rgdod[i] = dev->ring[idx];
            idx++;
            if (idx >= cap) {
                idx = 0u;
            }
        }
    }

    if (!peek && toCopy > 0u) {
        dev->bufTail = (dev->bufTail + toCopy) % cap;
        dev->bufCount -= toCopy;
    }

    *pdwInOut = toCopy;
    hr = dev->bufOverflow ? DI_BUFFEROVERFLOW : DI_OK;
    if (!peek) {
        dev->bufOverflow = FALSE;
    }
    return hr;
}
