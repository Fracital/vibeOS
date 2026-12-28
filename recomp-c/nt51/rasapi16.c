/*
 * NT 5.1 (Windows XP SP1) WOW16 RASAPI16 (base/mvdm/wow16/rasapi16)
 * RASCONNSTATE state machine, RASERROR classifier/retryability helpers,
 * RASDIALPARAMS / phonebook entry name & phone number validator, and
 * active RAS connection slot table ported to freestanding C->WASM.
 *
 * Verified source origins under
 * /home/dev/src/NT5.1/Source/XPSP1/NT/base/mvdm/wow16/rasapi16/:
 *   - ras.h:
 *       UNLEN (20), PWLEN (14), DNLEN (15),
 *       RAS_MaxEntryName (20), RAS_MaxDeviceName (32),
 *       RAS_MaxDeviceType (16), RAS_MaxParamKey (32),
 *       RAS_MaxParamValue (128), RAS_MaxPhoneNumber (128),
 *       RAS_MaxCallbackNumber (48),
 *       RASDIALEVENT ("RasDialEvent"), WM_RASDIALEVENT (0xCCCD),
 *       RASCONN (dwSize 30), RASCONNSTATUS (dwSize 60),
 *       RASDIALPARAMS (dwSize 256), RASENTRYNAME (dwSize 26),
 *       RASCS_PAUSED (0x1000), RASCS_DONE (0x2000),
 *       RASCONNSTATE (RASCS_OpenPort = 0 .. RASCS_WaitForCallback = 17,
 *         RASCS_Interactive = 0x1000 .. RASCS_PasswordExpired = 0x1003,
 *         RASCS_Connected = 0x2000, RASCS_Disconnected = 0x2001).
 *   - raserror.h:
 *       ERROR_INVALID_HANDLE (6), ERROR_NOT_ENOUGH_MEMORY (8),
 *       RASBASE (600), SUCCESS (0), PENDING (600),
 *       ERROR_INVALID_PORT_HANDLE (601) .. ERROR_NO_ISDN_CHANNELS_AVAILABL (721),
 *       RASBASEEND (721).
 *   - rasapi16.c:
 *       Win32 struct field lengths NTUNLEN (256), NTPWLEN (256), NTDNLEN (15),
 *       MapErrorCode() mapping Win32 709->719, 710->717, 713->720, 714->721,
 *       RasDial, RasEnumConnections, RasEnumEntries, RasGetConnectStatus,
 *       RasGetErrorString, RasHangUp.
 *   - rasapi16.def:
 *       EXPORTS WEP, LibMain, RasDial, RasEnumConnections, RasEnumEntries,
 *       RasGetConnectStatus, RasGetErrorString, RasHangUp.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Freestanding helpers (avoid libc memcpy/memset imports) --- */

static void ras_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void ras_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t ras_copy_lit(uint8_t *dst, uint32_t cap, const char *lit) {
    uint32_t i = 0u;
    while (lit[i] != '\0') {
        if (dst != (uint8_t *)0 && i + 1u < cap) {
            dst[i] = (uint8_t)lit[i];
        }
        i++;
    }
    if (dst != (uint8_t *)0 && cap > 0u) {
        uint32_t end = (i < cap - 1u) ? i : (cap - 1u);
        dst[end] = 0u;
    }
    return i;
}

static uint32_t ras_copy_buf(uint8_t *dst, uint32_t cap, const uint8_t *src, uint32_t len) {
    uint32_t n = 0u;
    if (dst == (uint8_t *)0 || cap == 0u) {
        return len;
    }
    if (src != (const uint8_t *)0 && len > 0u) {
        n = (len < cap - 1u) ? len : (cap - 1u);
        ras_copy(dst, src, n);
    }
    dst[n] = 0u;
    return n;
}

/* --- Constants from NT 5.1 ras.h --- */

#define RAS_MAX_ENTRY_NAME          20u
#define RAS_MAX_DEVICE_NAME         32u
#define RAS_MAX_DEVICE_TYPE         16u
#define RAS_MAX_PARAM_KEY           32u
#define RAS_MAX_PARAM_VALUE         128u
#define RAS_MAX_PHONE_NUMBER        128u
#define RAS_MAX_CALLBACK_NUMBER     48u

#define RAS_UNLEN_16                20u
#define RAS_PWLEN_16                14u
#define RAS_DNLEN_16                15u

/* Win32 lengths from rasapi16.c */
#define RAS_NTUNLEN                 256u
#define RAS_NTPWLEN                 256u
#define RAS_NTDNLEN                 15u

#define WM_RASDIALEVENT             0xCCCDu

/* Expected Win16 packed(2) structure sizes from ras.h comments */
#define RAS_SIZE_RASCONN_16         30u
#define RAS_SIZE_RASCONNSTATUS_16   60u
#define RAS_SIZE_RASDIALPARAMS_16   256u
#define RAS_SIZE_RASENTRYNAME_16    26u

/* RASCONNSTATE flags and values from ras.h */
#define RASCS_PAUSED                0x1000u
#define RASCS_DONE                  0x2000u

#define RASCS_OpenPort              0u
#define RASCS_PortOpened            1u
#define RASCS_ConnectDevice         2u
#define RASCS_DeviceConnected       3u
#define RASCS_AllDevicesConnected   4u
#define RASCS_Authenticate          5u
#define RASCS_AuthNotify            6u
#define RASCS_AuthRetry             7u
#define RASCS_AuthCallback          8u
#define RASCS_AuthChangePassword    9u
#define RASCS_AuthProject           10u
#define RASCS_AuthLinkSpeed         11u
#define RASCS_AuthAck               12u
#define RASCS_ReAuthenticate        13u
#define RASCS_Authenticated         14u
#define RASCS_PrepareForCallback    15u
#define RASCS_WaitForModemReset     16u
#define RASCS_WaitForCallback       17u

#define RASCS_Interactive           (RASCS_PAUSED + 0u) /* 0x1000 */
#define RASCS_RetryAuthentication   (RASCS_PAUSED + 1u) /* 0x1001 */
#define RASCS_CallbackSetByCaller   (RASCS_PAUSED + 2u) /* 0x1002 */
#define RASCS_PasswordExpired       (RASCS_PAUSED + 3u) /* 0x1003 */

#define RASCS_Connected             (RASCS_DONE + 0u)   /* 0x2000 */
#define RASCS_Disconnected          (RASCS_DONE + 1u)   /* 0x2001 */

/* Connection phases returned by ras_state_phase() */
#define RAS_PHASE_INVALID           0u
#define RAS_PHASE_DEVICE            1u /* OpenPort .. AllDevicesConnected */
#define RAS_PHASE_AUTH              2u /* Authenticate .. Authenticated */
#define RAS_PHASE_CALLBACK          3u /* PrepareForCallback .. WaitForCallback */
#define RAS_PHASE_PAUSED            4u /* Interactive .. PasswordExpired */
#define RAS_PHASE_CONNECTED         5u /* Connected */
#define RAS_PHASE_DISCONNECTED      6u /* Disconnected */

/* --- Error codes from NT 5.1 raserror.h --- */

#define SUCCESS                             0u
#define ERROR_INVALID_HANDLE                6u
#define ERROR_NOT_ENOUGH_MEMORY             8u
#define ERROR_INVALID_PARAMETER             87u

#define RASBASE                             600u
#define PENDING                             (RASBASE + 0u)   /* 600 */
#define ERROR_INVALID_PORT_HANDLE           (RASBASE + 1u)   /* 601 */
#define ERROR_PORT_ALREADY_OPEN             (RASBASE + 2u)   /* 602 */
#define ERROR_BUFFER_TOO_SMALL              (RASBASE + 3u)   /* 603 */
#define ERROR_WRONG_INFO_SPECIFIED          (RASBASE + 4u)   /* 604 */
#define ERROR_CANNOT_SET_PORT_INFO          (RASBASE + 5u)   /* 605 */
#define ERROR_PORT_NOT_CONNECTED            (RASBASE + 6u)   /* 606 */
#define ERROR_EVENT_INVALID                 (RASBASE + 7u)   /* 607 */
#define ERROR_DEVICE_DOES_NOT_EXIST         (RASBASE + 8u)   /* 608 */
#define ERROR_DEVICETYPE_DOES_NOT_EXIST     (RASBASE + 9u)   /* 609 */
#define ERROR_INVALID_BUFFER                (RASBASE + 10u)  /* 610 */
#define ERROR_ROUTE_NOT_AVAILABLE           (RASBASE + 11u)  /* 611 */
#define ERROR_ROUTE_NOT_ALLOCATED           (RASBASE + 12u)  /* 612 */
#define ERROR_INVALID_COMPRESSION_SPECI     (RASBASE + 13u)  /* 613 */
#define ERROR_OUT_OF_BUFFERS                (RASBASE + 14u)  /* 614 */
#define ERROR_PORT_NOT_FOUND                (RASBASE + 15u)  /* 615 */
#define ERROR_ASYNC_REQUEST_PENDING         (RASBASE + 16u)  /* 616 */
#define ERROR_ALREADY_DISCONNECTING         (RASBASE + 17u)  /* 617 */
#define ERROR_PORT_NOT_OPEN                 (RASBASE + 18u)  /* 618 */
#define ERROR_PORT_DISCONNECTED             (RASBASE + 19u)  /* 619 */
#define ERROR_NO_ENDPOINTS                  (RASBASE + 20u)  /* 620 */
#define ERROR_CANNOT_OPEN_PHONEBOOK         (RASBASE + 21u)  /* 621 */
#define ERROR_CANNOT_LOAD_PHONEBOOK         (RASBASE + 22u)  /* 622 */
#define ERROR_CANNOT_FIND_PHONEBOOK_ENT     (RASBASE + 23u)  /* 623 */
#define ERROR_CANNOT_WRITE_PHONEBOOK        (RASBASE + 24u)  /* 624 */
#define ERROR_CORRUPT_PHONEBOOK             (RASBASE + 25u)  /* 625 */
#define ERROR_CANNOT_LOAD_STRING            (RASBASE + 26u)  /* 626 */
#define ERROR_KEY_NOT_FOUND                 (RASBASE + 27u)  /* 627 */
#define ERROR_DISCONNECTION                 (RASBASE + 28u)  /* 628 */
#define ERROR_REMOTE_DISCONNECTION          (RASBASE + 29u)  /* 629 */
#define ERROR_HARDWARE_FAILURE              (RASBASE + 30u)  /* 630 */
#define ERROR_USER_DISCONNECTION            (RASBASE + 31u)  /* 631 */
#define ERROR_INVALID_SIZE                  (RASBASE + 32u)  /* 632 */
#define ERROR_PORT_NOT_AVAILABLE            (RASBASE + 33u)  /* 633 */
#define ERROR_CANNOT_PROJECT_CLIENT         (RASBASE + 34u)  /* 634 */
#define ERROR_UNKNOWN                       (RASBASE + 35u)  /* 635 */
#define ERROR_WRONG_DEVICE_ATTACHED         (RASBASE + 36u)  /* 636 */
#define ERROR_BAD_STRING                    (RASBASE + 37u)  /* 637 */
#define ERROR_REQUEST_TIMEOUT               (RASBASE + 38u)  /* 638 */
#define ERROR_CANNOT_GET_LANA               (RASBASE + 39u)  /* 639 */
#define ERROR_NETBIOS_ERROR                 (RASBASE + 40u)  /* 640 */
#define ERROR_SERVER_OUT_OF_RESOURCES       (RASBASE + 41u)  /* 641 */
#define ERROR_NAME_EXISTS_ON_NET            (RASBASE + 42u)  /* 642 */
#define ERROR_SERVER_GENERAL_NET_FAILUR     (RASBASE + 43u)  /* 643 */
#define WARNING_MSG_ALIAS_NOT_ADDED         (RASBASE + 44u)  /* 644 */
#define ERROR_AUTH_INTERNAL                 (RASBASE + 45u)  /* 645 */
#define ERROR_RESTRICTED_LOGON_HOURS        (RASBASE + 46u)  /* 646 */
#define ERROR_ACCT_DISABLED                 (RASBASE + 47u)  /* 647 */
#define ERROR_PASSWD_EXPIRED                (RASBASE + 48u)  /* 648 */
#define ERROR_NO_DIALIN_PERMISSION          (RASBASE + 49u)  /* 649 */
#define ERROR_SERVER_NOT_RESPONDING         (RASBASE + 50u)  /* 650 */
#define ERROR_FROM_DEVICE                   (RASBASE + 51u)  /* 651 */
#define ERROR_UNRECOGNIZED_RESPONSE         (RASBASE + 52u)  /* 652 */
#define ERROR_MACRO_NOT_FOUND               (RASBASE + 53u)  /* 653 */
#define ERROR_MACRO_NOT_DEFINED             (RASBASE + 54u)  /* 654 */
#define ERROR_MESSAGE_MACRO_NOT_FOUND       (RASBASE + 55u)  /* 655 */
#define ERROR_DEFAULTOFF_MACRO_NOT_FOUN     (RASBASE + 56u)  /* 656 */
#define ERROR_FILE_COULD_NOT_BE_OPENED      (RASBASE + 57u)  /* 657 */
#define ERROR_DEVICENAME_TOO_LONG           (RASBASE + 58u)  /* 658 */
#define ERROR_DEVICENAME_NOT_FOUND          (RASBASE + 59u)  /* 659 */
#define ERROR_NO_RESPONSES                  (RASBASE + 60u)  /* 660 */
#define ERROR_NO_COMMAND_FOUND              (RASBASE + 61u)  /* 661 */
#define ERROR_WRONG_KEY_SPECIFIED           (RASBASE + 62u)  /* 662 */
#define ERROR_UNKNOWN_DEVICE_TYPE           (RASBASE + 63u)  /* 663 */
#define ERROR_ALLOCATING_MEMORY             (RASBASE + 64u)  /* 664 */
#define ERROR_PORT_NOT_CONFIGURED           (RASBASE + 65u)  /* 665 */
#define ERROR_DEVICE_NOT_READY              (RASBASE + 66u)  /* 666 */
#define ERROR_READING_INI_FILE              (RASBASE + 67u)  /* 667 */
#define ERROR_NO_CONNECTION                 (RASBASE + 68u)  /* 668 */
#define ERROR_BAD_USAGE_IN_INI_FILE         (RASBASE + 69u)  /* 669 */
#define ERROR_READING_SECTIONNAME           (RASBASE + 70u)  /* 670 */
#define ERROR_READING_DEVICETYPE            (RASBASE + 71u)  /* 671 */
#define ERROR_READING_DEVICENAME            (RASBASE + 72u)  /* 672 */
#define ERROR_READING_USAGE                 (RASBASE + 73u)  /* 673 */
#define ERROR_READING_MAXCONNECTBPS         (RASBASE + 74u)  /* 674 */
#define ERROR_READING_MAXCARRIERBPS         (RASBASE + 75u)  /* 675 */
#define ERROR_LINE_BUSY                     (RASBASE + 76u)  /* 676 */
#define ERROR_VOICE_ANSWER                  (RASBASE + 77u)  /* 677 */
#define ERROR_NO_ANSWER                     (RASBASE + 78u)  /* 678 */
#define ERROR_NO_CARRIER                    (RASBASE + 79u)  /* 679 */
#define ERROR_NO_DIALTONE                   (RASBASE + 80u)  /* 680 */
#define ERROR_IN_COMMAND                    (RASBASE + 81u)  /* 681 */
#define ERROR_WRITING_SECTIONNAME           (RASBASE + 82u)  /* 682 */
#define ERROR_WRITING_DEVICETYPE            (RASBASE + 83u)  /* 683 */
#define ERROR_WRITING_DEVICENAME            (RASBASE + 84u)  /* 684 */
#define ERROR_WRITING_MAXCONNECTBPS         (RASBASE + 85u)  /* 685 */
#define ERROR_WRITING_MAXCARRIERBPS         (RASBASE + 86u)  /* 686 */
#define ERROR_WRITING_USAGE                 (RASBASE + 87u)  /* 687 */
#define ERROR_WRITING_DEFAULTOFF            (RASBASE + 88u)  /* 688 */
#define ERROR_READING_DEFAULTOFF            (RASBASE + 89u)  /* 689 */
#define ERROR_EMPTY_INI_FILE                (RASBASE + 90u)  /* 690 */
#define ERROR_AUTHENTICATION_FAILURE        (RASBASE + 91u)  /* 691 */
#define ERROR_PORT_OR_DEVICE                (RASBASE + 92u)  /* 692 */
#define ERROR_NOT_BINARY_MACRO              (RASBASE + 93u)  /* 693 */
#define ERROR_DCB_NOT_FOUND                 (RASBASE + 94u)  /* 694 */
#define ERROR_STATE_MACHINES_NOT_STARTE     (RASBASE + 95u)  /* 695 */
#define ERROR_STATE_MACHINES_ALREADY_ST     (RASBASE + 96u)  /* 696 */
#define ERROR_PARTIAL_RESPONSE_LOOPING      (RASBASE + 97u)  /* 697 */
#define ERROR_UNKNOWN_RESPONSE_KEY          (RASBASE + 98u)  /* 698 */
#define ERROR_RECV_BUF_FULL                 (RASBASE + 99u)  /* 699 */
#define ERROR_CMD_TOO_LONG                  (RASBASE + 100u) /* 700 */
#define ERROR_UNSUPPORTED_BPS               (RASBASE + 101u) /* 701 */
#define ERROR_UNEXPECTED_RESPONSE           (RASBASE + 102u) /* 702 */
#define ERROR_INTERACTIVE_MODE              (RASBASE + 103u) /* 703 */
#define ERROR_BAD_CALLBACK_NUMBER           (RASBASE + 104u) /* 704 */
#define ERROR_INVALID_AUTH_STATE            (RASBASE + 105u) /* 705 */
#define ERROR_WRITING_INITBPS               (RASBASE + 106u) /* 706 */
#define ERROR_INVALID_WIN_HANDLE            (RASBASE + 107u) /* 707 */
#define ERROR_NO_PASSWORD                   (RASBASE + 108u) /* 708 */
#define ERROR_NO_USERNAME                   (RASBASE + 109u) /* 709 */
#define ERROR_CANNOT_START_STATE_MACHIN     (RASBASE + 110u) /* 710 */
#define ERROR_GETTING_COMMSTATE             (RASBASE + 111u) /* 711 */
#define ERROR_SETTING_COMMSTATE             (RASBASE + 112u) /* 712 */
#define ERROR_COMM_FUNCTION                 (RASBASE + 113u) /* 713 */
#define ERROR_CONFIGURATION_PROBLEM         (RASBASE + 114u) /* 714 */
#define ERROR_X25_DIAGNOSTIC                (RASBASE + 115u) /* 715 */
#define ERROR_TOO_MANY_LINE_ERRORS          (RASBASE + 116u) /* 716 */
#define ERROR_OVERRUN                       (RASBASE + 117u) /* 717 */
#define ERROR_ACCT_EXPIRED                  (RASBASE + 118u) /* 718 */
#define ERROR_CHANGING_PASSWORD             (RASBASE + 119u) /* 719 */
#define ERROR_NO_ACTIVE_ISDN_LINES          (RASBASE + 120u) /* 720 */
#define ERROR_NO_ISDN_CHANNELS_AVAILABL     (RASBASE + 121u) /* 721 */
#define RASBASEEND                          (RASBASE + 121u) /* 721 */

/* Error category IDs */
#define RAS_ERRCAT_SUCCESS                  0u
#define RAS_ERRCAT_PENDING                  1u
#define RAS_ERRCAT_PORT_DEVICE              2u
#define RAS_ERRCAT_BUFFER_PARAM             3u
#define RAS_ERRCAT_PHONEBOOK_INI            4u
#define RAS_ERRCAT_DISCONNECT               5u
#define RAS_ERRCAT_AUTH_SECURITY            6u
#define RAS_ERRCAT_LINE_CALL                7u
#define RAS_ERRCAT_NETWORK_SERVER           8u
#define RAS_ERRCAT_STATE_MACHINE            9u
#define RAS_ERRCAT_UNKNOWN                  10u

/* --- Section 1: RASCONNSTATE state machine --- */

WASM_EXPORT uint32_t ras_state_is_valid(uint32_t state) {
    if (state <= RASCS_WaitForCallback) {
        return 1u;
    }
    if (state >= RASCS_Interactive && state <= RASCS_PasswordExpired) {
        return 1u;
    }
    if (state == RASCS_Connected || state == RASCS_Disconnected) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t ras_state_is_paused(uint32_t state) {
    return (state >= RASCS_Interactive && state <= RASCS_PasswordExpired) ? 1u : 0u;
}

WASM_EXPORT uint32_t ras_state_is_done(uint32_t state) {
    return (state == RASCS_Connected || state == RASCS_Disconnected) ? 1u : 0u;
}

WASM_EXPORT uint32_t ras_state_phase(uint32_t state) {
    if (state <= RASCS_AllDevicesConnected) {
        return RAS_PHASE_DEVICE;
    }
    if (state >= RASCS_Authenticate && state <= RASCS_Authenticated) {
        return RAS_PHASE_AUTH;
    }
    if (state >= RASCS_PrepareForCallback && state <= RASCS_WaitForCallback) {
        return RAS_PHASE_CALLBACK;
    }
    if (state >= RASCS_Interactive && state <= RASCS_PasswordExpired) {
        return RAS_PHASE_PAUSED;
    }
    if (state == RASCS_Connected) {
        return RAS_PHASE_CONNECTED;
    }
    if (state == RASCS_Disconnected) {
        return RAS_PHASE_DISCONNECTED;
    }
    return RAS_PHASE_INVALID;
}

/*
 * Canonical forward progression for simulated dial-up establishment.
 * Callback/auth sub-loops are handled explicitly via ras_advance_state()
 * or ras_pause_for() / ras_resume_from_pause().
 */
WASM_EXPORT uint32_t ras_state_next(uint32_t state) {
    switch (state) {
        case RASCS_OpenPort:            return RASCS_PortOpened;
        case RASCS_PortOpened:          return RASCS_ConnectDevice;
        case RASCS_ConnectDevice:       return RASCS_DeviceConnected;
        case RASCS_DeviceConnected:     return RASCS_AllDevicesConnected;
        case RASCS_AllDevicesConnected: return RASCS_Authenticate;
        case RASCS_Authenticate:        return RASCS_AuthProject;
        case RASCS_AuthNotify:          return RASCS_AuthProject;
        case RASCS_AuthRetry:           return RASCS_Authenticate;
        case RASCS_AuthCallback:        return RASCS_PrepareForCallback;
        case RASCS_AuthChangePassword:  return RASCS_Authenticate;
        case RASCS_AuthProject:         return RASCS_AuthLinkSpeed;
        case RASCS_AuthLinkSpeed:       return RASCS_AuthAck;
        case RASCS_AuthAck:             return RASCS_Authenticated;
        case RASCS_ReAuthenticate:      return RASCS_Authenticated;
        case RASCS_Authenticated:       return RASCS_Connected;
        case RASCS_PrepareForCallback:  return RASCS_WaitForModemReset;
        case RASCS_WaitForModemReset:   return RASCS_WaitForCallback;
        case RASCS_WaitForCallback:     return RASCS_ConnectDevice;
        case RASCS_Interactive:         return RASCS_Authenticate;
        case RASCS_RetryAuthentication: return RASCS_AuthRetry;
        case RASCS_CallbackSetByCaller: return RASCS_PrepareForCallback;
        case RASCS_PasswordExpired:     return RASCS_AuthChangePassword;
        case RASCS_Connected:           return RASCS_Connected;
        case RASCS_Disconnected:        return RASCS_Disconnected;
        default:                        return RASCS_Disconnected;
    }
}

WASM_EXPORT uint32_t ras_state_can_transition(uint32_t from_state, uint32_t to_state) {
    uint32_t from_phase;
    uint32_t to_phase;

    if (!ras_state_is_valid(from_state) || !ras_state_is_valid(to_state)) {
        return 0u;
    }
    if (from_state == to_state) {
        return 1u;
    }
    /* Disconnected is terminal; cannot leave without a new RasDial */
    if (from_state == RASCS_Disconnected) {
        return 0u;
    }
    /* Any live state can hang up / disconnect */
    if (to_state == RASCS_Disconnected) {
        return 1u;
    }
    /* Once connected, only disconnect (or re-authenticate) is valid */
    if (from_state == RASCS_Connected) {
        return (to_state == RASCS_ReAuthenticate) ? 1u : 0u;
    }

    from_phase = ras_state_phase(from_state);
    to_phase = ras_state_phase(to_state);

    if (from_phase == RAS_PHASE_DEVICE) {
        if (to_phase == RAS_PHASE_DEVICE && to_state > from_state) {
            return 1u;
        }
        if (from_state == RASCS_AllDevicesConnected &&
            (to_state == RASCS_Authenticate || to_state == RASCS_Interactive)) {
            return 1u;
        }
        return (to_state == RASCS_Interactive) ? 1u : 0u;
    }

    if (from_phase == RAS_PHASE_AUTH) {
        if (to_phase == RAS_PHASE_AUTH) {
            return 1u;
        }
        if (to_phase == RAS_PHASE_CALLBACK || to_phase == RAS_PHASE_PAUSED) {
            return 1u;
        }
        if (from_state == RASCS_Authenticated && to_state == RASCS_Connected) {
            return 1u;
        }
        return 0u;
    }

    if (from_phase == RAS_PHASE_CALLBACK) {
        if (to_state >= from_state && to_phase == RAS_PHASE_CALLBACK) {
            return 1u;
        }
        if (from_state == RASCS_WaitForCallback && to_state == RASCS_ConnectDevice) {
            return 1u;
        }
        if (to_state == RASCS_CallbackSetByCaller) {
            return 1u;
        }
        return 0u;
    }

    if (from_phase == RAS_PHASE_PAUSED) {
        switch (from_state) {
            case RASCS_Interactive:
                return (to_state == RASCS_Authenticate || to_state == RASCS_ConnectDevice) ? 1u : 0u;
            case RASCS_RetryAuthentication:
                return (to_state == RASCS_AuthRetry || to_state == RASCS_Authenticate) ? 1u : 0u;
            case RASCS_CallbackSetByCaller:
                return (to_state == RASCS_PrepareForCallback || to_state == RASCS_AuthCallback) ? 1u : 0u;
            case RASCS_PasswordExpired:
                return (to_state == RASCS_AuthChangePassword || to_state == RASCS_Authenticate) ? 1u : 0u;
            default:
                return 0u;
        }
    }

    return 0u;
}

WASM_EXPORT uint32_t ras_state_copy_name(uint32_t state, uint8_t *dst, uint32_t cap) {
    const char *name;
    switch (state) {
        case RASCS_OpenPort:            name = "OpenPort"; break;
        case RASCS_PortOpened:          name = "PortOpened"; break;
        case RASCS_ConnectDevice:       name = "ConnectDevice"; break;
        case RASCS_DeviceConnected:     name = "DeviceConnected"; break;
        case RASCS_AllDevicesConnected: name = "AllDevicesConnected"; break;
        case RASCS_Authenticate:        name = "Authenticate"; break;
        case RASCS_AuthNotify:          name = "AuthNotify"; break;
        case RASCS_AuthRetry:           name = "AuthRetry"; break;
        case RASCS_AuthCallback:        name = "AuthCallback"; break;
        case RASCS_AuthChangePassword:  name = "AuthChangePassword"; break;
        case RASCS_AuthProject:         name = "AuthProject"; break;
        case RASCS_AuthLinkSpeed:       name = "AuthLinkSpeed"; break;
        case RASCS_AuthAck:             name = "AuthAck"; break;
        case RASCS_ReAuthenticate:      name = "ReAuthenticate"; break;
        case RASCS_Authenticated:       name = "Authenticated"; break;
        case RASCS_PrepareForCallback:  name = "PrepareForCallback"; break;
        case RASCS_WaitForModemReset:   name = "WaitForModemReset"; break;
        case RASCS_WaitForCallback:     name = "WaitForCallback"; break;
        case RASCS_Interactive:         name = "Interactive"; break;
        case RASCS_RetryAuthentication: name = "RetryAuthentication"; break;
        case RASCS_CallbackSetByCaller: name = "CallbackSetByCaller"; break;
        case RASCS_PasswordExpired:     name = "PasswordExpired"; break;
        case RASCS_Connected:           name = "Connected"; break;
        case RASCS_Disconnected:        name = "Disconnected"; break;
        default:                        name = "Unknown"; break;
    }
    return ras_copy_lit(dst, cap, name);
}

WASM_EXPORT uint32_t ras_get_wm_rasdialevent(void) {
    return WM_RASDIALEVENT;
}

/* Returns expected Win16 packed(2) struct size from ras.h (0 if unknown id).
 * kind: 0=RASCONN(30), 1=RASCONNSTATUS(60), 2=RASDIALPARAMS(256), 3=RASENTRYNAME(26)
 */
WASM_EXPORT uint32_t ras_expected_struct_size16(uint32_t kind) {
    switch (kind) {
        case 0u: return RAS_SIZE_RASCONN_16;
        case 1u: return RAS_SIZE_RASCONNSTATUS_16;
        case 2u: return RAS_SIZE_RASDIALPARAMS_16;
        case 3u: return RAS_SIZE_RASENTRYNAME_16;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t ras_check_struct_size16(uint32_t kind, uint32_t dw_size) {
    uint32_t expected = ras_expected_struct_size16(kind);
    if (expected == 0u || dw_size != expected) {
        return ERROR_INVALID_SIZE;
    }
    return SUCCESS;
}

/* --- Section 2: RASERROR classifier & helpers (raserror.h / rasapi16.c) --- */

WASM_EXPORT uint32_t ras_error_is_known(uint32_t err) {
    if (err == SUCCESS || err == ERROR_INVALID_HANDLE || err == ERROR_NOT_ENOUGH_MEMORY) {
        return 1u;
    }
    if (err >= RASBASE && err <= RASBASEEND) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t ras_error_is_warning(uint32_t err) {
    return (err == WARNING_MSG_ALIAS_NOT_ADDED) ? 1u : 0u;
}

WASM_EXPORT uint32_t ras_error_classify(uint32_t err) {
    if (err == SUCCESS) {
        return RAS_ERRCAT_SUCCESS;
    }
    switch (err) {
        case PENDING:
        case ERROR_ASYNC_REQUEST_PENDING:
            return RAS_ERRCAT_PENDING;

        case ERROR_INVALID_HANDLE:
        case ERROR_NOT_ENOUGH_MEMORY:
        case ERROR_BUFFER_TOO_SMALL:
        case ERROR_WRONG_INFO_SPECIFIED:
        case ERROR_INVALID_BUFFER:
        case ERROR_INVALID_COMPRESSION_SPECI:
        case ERROR_OUT_OF_BUFFERS:
        case ERROR_INVALID_SIZE:
        case ERROR_BAD_STRING:
        case ERROR_ALLOCATING_MEMORY:
        case ERROR_INVALID_WIN_HANDLE:
        case ERROR_INVALID_PARAMETER:
            return RAS_ERRCAT_BUFFER_PARAM;

        case ERROR_INVALID_PORT_HANDLE:
        case ERROR_PORT_ALREADY_OPEN:
        case ERROR_CANNOT_SET_PORT_INFO:
        case ERROR_PORT_NOT_CONNECTED:
        case ERROR_EVENT_INVALID:
        case ERROR_DEVICE_DOES_NOT_EXIST:
        case ERROR_DEVICETYPE_DOES_NOT_EXIST:
        case ERROR_PORT_NOT_FOUND:
        case ERROR_PORT_NOT_OPEN:
        case ERROR_PORT_DISCONNECTED:
        case ERROR_NO_ENDPOINTS:
        case ERROR_HARDWARE_FAILURE:
        case ERROR_PORT_NOT_AVAILABLE:
        case ERROR_WRONG_DEVICE_ATTACHED:
        case ERROR_FROM_DEVICE:
        case ERROR_DEVICENAME_TOO_LONG:
        case ERROR_DEVICENAME_NOT_FOUND:
        case ERROR_UNKNOWN_DEVICE_TYPE:
        case ERROR_PORT_NOT_CONFIGURED:
        case ERROR_DEVICE_NOT_READY:
        case ERROR_PORT_OR_DEVICE:
        case ERROR_DCB_NOT_FOUND:
        case ERROR_RECV_BUF_FULL:
        case ERROR_UNSUPPORTED_BPS:
        case ERROR_GETTING_COMMSTATE:
        case ERROR_SETTING_COMMSTATE:
        case ERROR_COMM_FUNCTION:
        case ERROR_CONFIGURATION_PROBLEM:
            return RAS_ERRCAT_PORT_DEVICE;

        case ERROR_CANNOT_OPEN_PHONEBOOK:
        case ERROR_CANNOT_LOAD_PHONEBOOK:
        case ERROR_CANNOT_FIND_PHONEBOOK_ENT:
        case ERROR_CANNOT_WRITE_PHONEBOOK:
        case ERROR_CORRUPT_PHONEBOOK:
        case ERROR_CANNOT_LOAD_STRING:
        case ERROR_KEY_NOT_FOUND:
        case ERROR_MACRO_NOT_FOUND:
        case ERROR_MACRO_NOT_DEFINED:
        case ERROR_MESSAGE_MACRO_NOT_FOUND:
        case ERROR_DEFAULTOFF_MACRO_NOT_FOUN:
        case ERROR_FILE_COULD_NOT_BE_OPENED:
        case ERROR_NO_RESPONSES:
        case ERROR_NO_COMMAND_FOUND:
        case ERROR_WRONG_KEY_SPECIFIED:
        case ERROR_READING_INI_FILE:
        case ERROR_BAD_USAGE_IN_INI_FILE:
        case ERROR_READING_SECTIONNAME:
        case ERROR_READING_DEVICETYPE:
        case ERROR_READING_DEVICENAME:
        case ERROR_READING_USAGE:
        case ERROR_READING_MAXCONNECTBPS:
        case ERROR_READING_MAXCARRIERBPS:
        case ERROR_IN_COMMAND:
        case ERROR_WRITING_SECTIONNAME:
        case ERROR_WRITING_DEVICETYPE:
        case ERROR_WRITING_DEVICENAME:
        case ERROR_WRITING_MAXCONNECTBPS:
        case ERROR_WRITING_MAXCARRIERBPS:
        case ERROR_WRITING_USAGE:
        case ERROR_WRITING_DEFAULTOFF:
        case ERROR_READING_DEFAULTOFF:
        case ERROR_EMPTY_INI_FILE:
        case ERROR_NOT_BINARY_MACRO:
        case ERROR_UNKNOWN_RESPONSE_KEY:
        case ERROR_WRITING_INITBPS:
            return RAS_ERRCAT_PHONEBOOK_INI;

        case ERROR_ALREADY_DISCONNECTING:
        case ERROR_DISCONNECTION:
        case ERROR_REMOTE_DISCONNECTION:
        case ERROR_USER_DISCONNECTION:
        case ERROR_NO_CONNECTION:
            return RAS_ERRCAT_DISCONNECT;

        case ERROR_AUTH_INTERNAL:
        case ERROR_RESTRICTED_LOGON_HOURS:
        case ERROR_ACCT_DISABLED:
        case ERROR_PASSWD_EXPIRED:
        case ERROR_NO_DIALIN_PERMISSION:
        case ERROR_AUTHENTICATION_FAILURE:
        case ERROR_BAD_CALLBACK_NUMBER:
        case ERROR_INVALID_AUTH_STATE:
        case ERROR_NO_PASSWORD:
        case ERROR_NO_USERNAME:
        case ERROR_ACCT_EXPIRED:
        case ERROR_CHANGING_PASSWORD:
            return RAS_ERRCAT_AUTH_SECURITY;

        case ERROR_REQUEST_TIMEOUT:
        case ERROR_LINE_BUSY:
        case ERROR_VOICE_ANSWER:
        case ERROR_NO_ANSWER:
        case ERROR_NO_CARRIER:
        case ERROR_NO_DIALTONE:
        case ERROR_X25_DIAGNOSTIC:
        case ERROR_TOO_MANY_LINE_ERRORS:
        case ERROR_OVERRUN:
        case ERROR_NO_ACTIVE_ISDN_LINES:
        case ERROR_NO_ISDN_CHANNELS_AVAILABL:
            return RAS_ERRCAT_LINE_CALL;

        case ERROR_ROUTE_NOT_AVAILABLE:
        case ERROR_ROUTE_NOT_ALLOCATED:
        case ERROR_CANNOT_PROJECT_CLIENT:
        case ERROR_CANNOT_GET_LANA:
        case ERROR_NETBIOS_ERROR:
        case ERROR_SERVER_OUT_OF_RESOURCES:
        case ERROR_NAME_EXISTS_ON_NET:
        case ERROR_SERVER_GENERAL_NET_FAILUR:
        case WARNING_MSG_ALIAS_NOT_ADDED:
        case ERROR_SERVER_NOT_RESPONDING:
            return RAS_ERRCAT_NETWORK_SERVER;

        case ERROR_UNRECOGNIZED_RESPONSE:
        case ERROR_STATE_MACHINES_NOT_STARTE:
        case ERROR_STATE_MACHINES_ALREADY_ST:
        case ERROR_PARTIAL_RESPONSE_LOOPING:
        case ERROR_CMD_TOO_LONG:
        case ERROR_UNEXPECTED_RESPONSE:
        case ERROR_INTERACTIVE_MODE:
        case ERROR_CANNOT_START_STATE_MACHIN:
            return RAS_ERRCAT_STATE_MACHINE;

        default:
            return RAS_ERRCAT_UNKNOWN;
    }
}

WASM_EXPORT uint32_t ras_error_is_retryable(uint32_t err) {
    switch (err) {
        case PENDING:
        case ERROR_ASYNC_REQUEST_PENDING:
        case ERROR_OUT_OF_BUFFERS:
        case ERROR_NO_ENDPOINTS:
        case ERROR_PORT_NOT_AVAILABLE:
        case ERROR_DEVICE_NOT_READY:
        case ERROR_REMOTE_DISCONNECTION:
        case ERROR_DISCONNECTION:
        case ERROR_REQUEST_TIMEOUT:
        case ERROR_SERVER_OUT_OF_RESOURCES:
        case ERROR_SERVER_NOT_RESPONDING:
        case ERROR_LINE_BUSY:
        case ERROR_NO_ANSWER:
        case ERROR_NO_CARRIER:
        case ERROR_NO_DIALTONE:
        case ERROR_TOO_MANY_LINE_ERRORS:
        case ERROR_OVERRUN:
        case ERROR_NO_ACTIVE_ISDN_LINES:
        case ERROR_NO_ISDN_CHANNELS_AVAILABL:
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t ras_error_is_auth_failure(uint32_t err) {
    return (ras_error_classify(err) == RAS_ERRCAT_AUTH_SECURITY) ? 1u : 0u;
}

WASM_EXPORT uint32_t ras_error_is_disconnect(uint32_t err) {
    return (ras_error_classify(err) == RAS_ERRCAT_DISCONNECT) ? 1u : 0u;
}

/* Exact MapErrorCode() from NT 5.1 rasapi16.c */
WASM_EXPORT uint32_t ras_error_map_win32_to_win16(uint32_t dw_error) {
    switch (dw_error) {
        case 709u: return ERROR_CHANGING_PASSWORD;         /* 719 */
        case 710u: return ERROR_OVERRUN;                   /* 717 */
        case 713u: return ERROR_NO_ACTIVE_ISDN_LINES;      /* 720 */
        case 714u: return ERROR_NO_ISDN_CHANNELS_AVAILABL; /* 721 */
        default:   return dw_error;
    }
}

WASM_EXPORT uint32_t ras_error_copy_name(uint32_t err, uint8_t *dst, uint32_t cap) {
    const char *name;
    switch (err) {
        case SUCCESS:                         name = "SUCCESS"; break;
        case ERROR_INVALID_HANDLE:            name = "ERROR_INVALID_HANDLE"; break;
        case ERROR_NOT_ENOUGH_MEMORY:         name = "ERROR_NOT_ENOUGH_MEMORY"; break;
        case PENDING:                         name = "PENDING"; break;
        case ERROR_INVALID_PORT_HANDLE:       name = "ERROR_INVALID_PORT_HANDLE"; break;
        case ERROR_PORT_ALREADY_OPEN:         name = "ERROR_PORT_ALREADY_OPEN"; break;
        case ERROR_BUFFER_TOO_SMALL:          name = "ERROR_BUFFER_TOO_SMALL"; break;
        case ERROR_OUT_OF_BUFFERS:            name = "ERROR_OUT_OF_BUFFERS"; break;
        case ERROR_ASYNC_REQUEST_PENDING:     name = "ERROR_ASYNC_REQUEST_PENDING"; break;
        case ERROR_ALREADY_DISCONNECTING:     name = "ERROR_ALREADY_DISCONNECTING"; break;
        case ERROR_PORT_NOT_OPEN:             name = "ERROR_PORT_NOT_OPEN"; break;
        case ERROR_PORT_DISCONNECTED:         name = "ERROR_PORT_DISCONNECTED"; break;
        case ERROR_NO_ENDPOINTS:              name = "ERROR_NO_ENDPOINTS"; break;
        case ERROR_CANNOT_FIND_PHONEBOOK_ENT: name = "ERROR_CANNOT_FIND_PHONEBOOK_ENT"; break;
        case ERROR_DISCONNECTION:             name = "ERROR_DISCONNECTION"; break;
        case ERROR_REMOTE_DISCONNECTION:      name = "ERROR_REMOTE_DISCONNECTION"; break;
        case ERROR_HARDWARE_FAILURE:          name = "ERROR_HARDWARE_FAILURE"; break;
        case ERROR_USER_DISCONNECTION:        name = "ERROR_USER_DISCONNECTION"; break;
        case ERROR_INVALID_SIZE:              name = "ERROR_INVALID_SIZE"; break;
        case ERROR_PORT_NOT_AVAILABLE:        name = "ERROR_PORT_NOT_AVAILABLE"; break;
        case ERROR_BAD_STRING:                name = "ERROR_BAD_STRING"; break;
        case ERROR_REQUEST_TIMEOUT:           name = "ERROR_REQUEST_TIMEOUT"; break;
        case WARNING_MSG_ALIAS_NOT_ADDED:     name = "WARNING_MSG_ALIAS_NOT_ADDED"; break;
        case ERROR_RESTRICTED_LOGON_HOURS:    name = "ERROR_RESTRICTED_LOGON_HOURS"; break;
        case ERROR_ACCT_DISABLED:             name = "ERROR_ACCT_DISABLED"; break;
        case ERROR_PASSWD_EXPIRED:            name = "ERROR_PASSWD_EXPIRED"; break;
        case ERROR_NO_DIALIN_PERMISSION:      name = "ERROR_NO_DIALIN_PERMISSION"; break;
        case ERROR_SERVER_NOT_RESPONDING:     name = "ERROR_SERVER_NOT_RESPONDING"; break;
        case ERROR_DEVICE_NOT_READY:          name = "ERROR_DEVICE_NOT_READY"; break;
        case ERROR_NO_CONNECTION:             name = "ERROR_NO_CONNECTION"; break;
        case ERROR_LINE_BUSY:                 name = "ERROR_LINE_BUSY"; break;
        case ERROR_VOICE_ANSWER:              name = "ERROR_VOICE_ANSWER"; break;
        case ERROR_NO_ANSWER:                 name = "ERROR_NO_ANSWER"; break;
        case ERROR_NO_CARRIER:                name = "ERROR_NO_CARRIER"; break;
        case ERROR_NO_DIALTONE:               name = "ERROR_NO_DIALTONE"; break;
        case ERROR_AUTHENTICATION_FAILURE:    name = "ERROR_AUTHENTICATION_FAILURE"; break;
        case ERROR_BAD_CALLBACK_NUMBER:       name = "ERROR_BAD_CALLBACK_NUMBER"; break;
        case ERROR_NO_PASSWORD:               name = "ERROR_NO_PASSWORD"; break;
        case ERROR_NO_USERNAME:               name = "ERROR_NO_USERNAME"; break;
        case ERROR_TOO_MANY_LINE_ERRORS:      name = "ERROR_TOO_MANY_LINE_ERRORS"; break;
        case ERROR_OVERRUN:                   name = "ERROR_OVERRUN"; break;
        case ERROR_ACCT_EXPIRED:              name = "ERROR_ACCT_EXPIRED"; break;
        case ERROR_CHANGING_PASSWORD:         name = "ERROR_CHANGING_PASSWORD"; break;
        case ERROR_NO_ACTIVE_ISDN_LINES:      name = "ERROR_NO_ACTIVE_ISDN_LINES"; break;
        case ERROR_NO_ISDN_CHANNELS_AVAILABL: name = "ERROR_NO_ISDN_CHANNELS_AVAILABL"; break;
        default:                              name = "RAS_ERROR"; break;
    }
    return ras_copy_lit(dst, cap, name);
}

/* --- Section 3: RASDIALPARAMS / phonebook / phone number validator --- */

WASM_EXPORT uint32_t ras_is_valid_dial_char(uint8_t ch) {
    if (ch >= (uint8_t)'0' && ch <= (uint8_t)'9') {
        return 1u;
    }
    switch (ch) {
        case (uint8_t)'*':
        case (uint8_t)'#':
        case (uint8_t)'T':
        case (uint8_t)'t':
        case (uint8_t)'P':
        case (uint8_t)'p':
        case (uint8_t)'W':
        case (uint8_t)'w':
        case (uint8_t)',':
        case (uint8_t)'-':
        case (uint8_t)'(':
        case (uint8_t)')':
        case (uint8_t)' ':
            return 1u;
        default:
            return 0u;
    }
}

WASM_EXPORT uint32_t ras_validate_entry_name(const uint8_t *ptr, uint32_t len) {
    uint32_t i;
    uint32_t has_non_space = 0u;

    if (ptr == (const uint8_t *)0 || len == 0u) {
        return ERROR_CANNOT_FIND_PHONEBOOK_ENT;
    }
    if (len > RAS_MAX_ENTRY_NAME) {
        return ERROR_BAD_STRING;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = ptr[i];
        if (c < 0x20u || c == 0x7Fu || c == (uint8_t)'[' || c == (uint8_t)']') {
            return ERROR_BAD_STRING;
        }
        if (c != (uint8_t)' ') {
            has_non_space = 1u;
        }
    }
    if (!has_non_space) {
        return ERROR_CANNOT_FIND_PHONEBOOK_ENT;
    }
    return SUCCESS;
}

WASM_EXPORT uint32_t ras_validate_phone_number(const uint8_t *ptr, uint32_t len) {
    uint32_t i;
    uint32_t has_dial_digit = 0u;

    if (ptr == (const uint8_t *)0 || len == 0u || len > RAS_MAX_PHONE_NUMBER) {
        return ERROR_BAD_STRING;
    }
    for (i = 0u; i < len; i++) {
        uint8_t c = ptr[i];
        if (!ras_is_valid_dial_char(c)) {
            return ERROR_BAD_STRING;
        }
        if ((c >= (uint8_t)'0' && c <= (uint8_t)'9') ||
            c == (uint8_t)'*' || c == (uint8_t)'#') {
            has_dial_digit = 1u;
        }
    }
    if (!has_dial_digit) {
        return ERROR_BAD_STRING;
    }
    return SUCCESS;
}

WASM_EXPORT uint32_t ras_validate_callback_number(const uint8_t *ptr, uint32_t len) {
    uint32_t i;

    if (len == 0u) {
        return SUCCESS;
    }
    if (ptr == (const uint8_t *)0 || len > RAS_MAX_CALLBACK_NUMBER) {
        return ERROR_BAD_CALLBACK_NUMBER;
    }
    for (i = 0u; i < len; i++) {
        if (!ras_is_valid_dial_char(ptr[i])) {
            return ERROR_BAD_CALLBACK_NUMBER;
        }
    }
    return SUCCESS;
}

WASM_EXPORT uint32_t ras_validate_dial_params(
    uint32_t entry_len,
    uint32_t phone_len,
    uint32_t callback_len,
    uint32_t user_len,
    uint32_t pass_len,
    uint32_t domain_len,
    uint32_t is_win32
) {
    uint32_t max_user = is_win32 ? RAS_NTUNLEN : RAS_UNLEN_16;
    uint32_t max_pass = is_win32 ? RAS_NTPWLEN : RAS_PWLEN_16;
    uint32_t max_dom = is_win32 ? RAS_NTDNLEN : RAS_DNLEN_16;

    if (entry_len == 0u) {
        return ERROR_CANNOT_FIND_PHONEBOOK_ENT;
    }
    if (entry_len > RAS_MAX_ENTRY_NAME) {
        return ERROR_BAD_STRING;
    }
    if (phone_len > RAS_MAX_PHONE_NUMBER) {
        return ERROR_BAD_STRING;
    }
    if (callback_len > RAS_MAX_CALLBACK_NUMBER) {
        return ERROR_BAD_CALLBACK_NUMBER;
    }
    if (user_len > max_user || pass_len > max_pass || domain_len > max_dom) {
        return ERROR_BAD_STRING;
    }
    return SUCCESS;
}

/* --- Section 4: Active RAS connection slot table (16 slots) --- */

#define RAS_MAX_CONNECTIONS         16u
#define RAS_SCRATCH_SIZE            512u

typedef struct {
    uint32_t in_use;
    uint32_t handle;
    uint32_t state;
    uint32_t last_error;
    uint32_t step_count;
    uint32_t entry_len;
    uint32_t phone_len;
    uint32_t dev_type_len;
    uint32_t dev_name_len;
    uint8_t  entry_name[RAS_MAX_ENTRY_NAME + 1u];
    uint8_t  phone_number[RAS_MAX_PHONE_NUMBER + 1u];
    uint8_t  device_type[RAS_MAX_DEVICE_TYPE + 1u];
    uint8_t  device_name[RAS_MAX_DEVICE_NAME + 1u];
} RasConnSlot;

static RasConnSlot g_slots[RAS_MAX_CONNECTIONS];
static uint32_t g_next_gen = 1u;
static uint8_t g_scratch[RAS_SCRATCH_SIZE];

static int32_t ras_find_slot(uint32_t handle) {
    uint32_t i;
    if (handle == 0u) {
        return -1;
    }
    for (i = 0u; i < RAS_MAX_CONNECTIONS; i++) {
        if (g_slots[i].in_use && g_slots[i].handle == handle) {
            return (int32_t)i;
        }
    }
    return -1;
}

WASM_EXPORT uint8_t *ras_get_scratch_ptr(void) {
    return g_scratch;
}

WASM_EXPORT uint32_t ras_get_scratch_size(void) {
    return RAS_SCRATCH_SIZE;
}

WASM_EXPORT uint32_t ras_get_max_connections(void) {
    return RAS_MAX_CONNECTIONS;
}

WASM_EXPORT void ras_reset_all(void) {
    uint32_t i;
    for (i = 0u; i < RAS_MAX_CONNECTIONS; i++) {
        ras_zero((uint8_t *)&g_slots[i], (uint32_t)sizeof(RasConnSlot));
    }
    g_next_gen = 1u;
}

WASM_EXPORT uint32_t ras_dial_ex(
    const uint8_t *entry_ptr, uint32_t entry_len,
    const uint8_t *phone_ptr, uint32_t phone_len,
    const uint8_t *callback_ptr, uint32_t callback_len,
    uint32_t user_len,
    uint32_t pass_len,
    uint32_t domain_len,
    const uint8_t *devtype_ptr, uint32_t devtype_len,
    const uint8_t *devname_ptr, uint32_t devname_len,
    uint32_t *out_handle_ptr
) {
    uint32_t err;
    uint32_t i;
    int32_t free_idx = -1;
    uint32_t handle;
    RasConnSlot *slot;

    if (out_handle_ptr == (uint32_t *)0) {
        return ERROR_INVALID_PARAMETER;
    }
    *out_handle_ptr = 0u;

    err = ras_validate_entry_name(entry_ptr, entry_len);
    if (err != SUCCESS) {
        return err;
    }
    if (phone_len > 0u) {
        err = ras_validate_phone_number(phone_ptr, phone_len);
        if (err != SUCCESS) {
            return err;
        }
    }
    err = ras_validate_callback_number(callback_ptr, callback_len);
    if (err != SUCCESS) {
        return err;
    }
    err = ras_validate_dial_params(entry_len, phone_len, callback_len,
                                   user_len, pass_len, domain_len, 0u);
    if (err != SUCCESS) {
        return err;
    }
    if (devtype_len > RAS_MAX_DEVICE_TYPE) {
        return ERROR_DEVICETYPE_DOES_NOT_EXIST;
    }
    if (devname_len > RAS_MAX_DEVICE_NAME) {
        return ERROR_DEVICENAME_TOO_LONG;
    }

    for (i = 0u; i < RAS_MAX_CONNECTIONS; i++) {
        if (!g_slots[i].in_use) {
            free_idx = (int32_t)i;
            break;
        }
    }
    if (free_idx < 0) {
        return ERROR_OUT_OF_BUFFERS;
    }

    slot = &g_slots[(uint32_t)free_idx];
    ras_zero((uint8_t *)slot, (uint32_t)sizeof(RasConnSlot));

    handle = (g_next_gen << 8) | ((uint32_t)free_idx + 1u);
    g_next_gen++;
    if (g_next_gen == 0u || g_next_gen > 0x00FFFFFFu) {
        g_next_gen = 1u;
    }

    slot->in_use = 1u;
    slot->handle = handle;
    slot->state = RASCS_OpenPort;
    slot->last_error = SUCCESS;
    slot->step_count = 0u;
    slot->entry_len = ras_copy_buf(slot->entry_name, RAS_MAX_ENTRY_NAME + 1u, entry_ptr, entry_len);
    slot->phone_len = ras_copy_buf(slot->phone_number, RAS_MAX_PHONE_NUMBER + 1u, phone_ptr, phone_len);

    if (devtype_ptr != (const uint8_t *)0 && devtype_len > 0u) {
        slot->dev_type_len = ras_copy_buf(slot->device_type, RAS_MAX_DEVICE_TYPE + 1u, devtype_ptr, devtype_len);
    } else {
        slot->dev_type_len = ras_copy_lit(slot->device_type, RAS_MAX_DEVICE_TYPE + 1u, "modem");
    }

    if (devname_ptr != (const uint8_t *)0 && devname_len > 0u) {
        slot->dev_name_len = ras_copy_buf(slot->device_name, RAS_MAX_DEVICE_NAME + 1u, devname_ptr, devname_len);
    } else {
        slot->dev_name_len = ras_copy_lit(slot->device_name, RAS_MAX_DEVICE_NAME + 1u, "Standard 56000 bps Modem");
    }

    *out_handle_ptr = handle;
    return SUCCESS;
}

WASM_EXPORT uint32_t ras_dial(
    const uint8_t *entry_ptr, uint32_t entry_len,
    const uint8_t *phone_ptr, uint32_t phone_len,
    uint32_t *out_handle_ptr
) {
    return ras_dial_ex(
        entry_ptr, entry_len,
        phone_ptr, phone_len,
        (const uint8_t *)0, 0u,
        0u, 0u, 0u,
        (const uint8_t *)0, 0u,
        (const uint8_t *)0, 0u,
        out_handle_ptr
    );
}

WASM_EXPORT uint32_t ras_advance_state(uint32_t handle, uint32_t next_state, uint32_t error_code) {
    int32_t idx = ras_find_slot(handle);
    RasConnSlot *slot;

    if (idx < 0) {
        return ERROR_INVALID_HANDLE;
    }
    slot = &g_slots[(uint32_t)idx];
    if (!ras_state_can_transition(slot->state, next_state)) {
        return ERROR_INVALID_AUTH_STATE;
    }
    slot->state = next_state;
    slot->last_error = error_code;
    slot->step_count++;
    return SUCCESS;
}

WASM_EXPORT uint32_t ras_step_connect(uint32_t handle) {
    int32_t idx = ras_find_slot(handle);
    RasConnSlot *slot;
    uint32_t next;

    if (idx < 0) {
        return ERROR_INVALID_HANDLE;
    }
    slot = &g_slots[(uint32_t)idx];
    if (slot->state == RASCS_Disconnected) {
        return ERROR_PORT_DISCONNECTED;
    }
    if (slot->state == RASCS_Connected) {
        return SUCCESS;
    }
    next = ras_state_next(slot->state);
    slot->state = next;
    slot->step_count++;
    return SUCCESS;
}

WASM_EXPORT uint32_t ras_pause_for(uint32_t handle, uint32_t paused_state) {
    if (!ras_state_is_paused(paused_state)) {
        return ERROR_INVALID_PARAMETER;
    }
    return ras_advance_state(handle, paused_state, SUCCESS);
}

WASM_EXPORT uint32_t ras_resume_from_pause(uint32_t handle) {
    int32_t idx = ras_find_slot(handle);
    RasConnSlot *slot;

    if (idx < 0) {
        return ERROR_INVALID_HANDLE;
    }
    slot = &g_slots[(uint32_t)idx];
    if (!ras_state_is_paused(slot->state)) {
        return ERROR_INVALID_AUTH_STATE;
    }
    slot->state = ras_state_next(slot->state);
    slot->step_count++;
    return SUCCESS;
}

WASM_EXPORT uint32_t ras_hangup(uint32_t handle) {
    int32_t idx = ras_find_slot(handle);
    if (idx < 0) {
        return ERROR_INVALID_HANDLE;
    }
    ras_zero((uint8_t *)&g_slots[(uint32_t)idx], (uint32_t)sizeof(RasConnSlot));
    return SUCCESS;
}

WASM_EXPORT uint32_t ras_get_connection_state(uint32_t handle) {
    int32_t idx = ras_find_slot(handle);
    if (idx < 0) {
        return 0xFFFFFFFFu;
    }
    return g_slots[(uint32_t)idx].state;
}

WASM_EXPORT uint32_t ras_get_connection_error(uint32_t handle) {
    int32_t idx = ras_find_slot(handle);
    if (idx < 0) {
        return ERROR_INVALID_HANDLE;
    }
    return g_slots[(uint32_t)idx].last_error;
}

WASM_EXPORT uint32_t ras_get_step_count(uint32_t handle) {
    int32_t idx = ras_find_slot(handle);
    if (idx < 0) {
        return 0u;
    }
    return g_slots[(uint32_t)idx].step_count;
}

WASM_EXPORT uint32_t ras_get_connect_status(
    uint32_t handle,
    uint32_t *out_state_ptr,
    uint32_t *out_error_ptr,
    uint8_t *out_devtype_ptr, uint32_t devtype_cap,
    uint8_t *out_devname_ptr, uint32_t devname_cap
) {
    int32_t idx = ras_find_slot(handle);
    RasConnSlot *slot;

    if (idx < 0) {
        return ERROR_INVALID_HANDLE;
    }
    slot = &g_slots[(uint32_t)idx];
    if (out_state_ptr != (uint32_t *)0) {
        *out_state_ptr = slot->state;
    }
    if (out_error_ptr != (uint32_t *)0) {
        *out_error_ptr = slot->last_error;
    }
    if (out_devtype_ptr != (uint8_t *)0 && devtype_cap > 0u) {
        ras_copy_buf(out_devtype_ptr, devtype_cap, slot->device_type, slot->dev_type_len);
    }
    if (out_devname_ptr != (uint8_t *)0 && devname_cap > 0u) {
        ras_copy_buf(out_devname_ptr, devname_cap, slot->device_name, slot->dev_name_len);
    }
    return SUCCESS;
}

WASM_EXPORT uint32_t ras_get_entry_name(uint32_t handle, uint8_t *dst, uint32_t cap) {
    int32_t idx = ras_find_slot(handle);
    if (idx < 0) {
        return 0u;
    }
    return ras_copy_buf(dst, cap, g_slots[(uint32_t)idx].entry_name, g_slots[(uint32_t)idx].entry_len);
}

WASM_EXPORT uint32_t ras_get_phone_number(uint32_t handle, uint8_t *dst, uint32_t cap) {
    int32_t idx = ras_find_slot(handle);
    if (idx < 0) {
        return 0u;
    }
    return ras_copy_buf(dst, cap, g_slots[(uint32_t)idx].phone_number, g_slots[(uint32_t)idx].phone_len);
}

WASM_EXPORT uint32_t ras_active_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < RAS_MAX_CONNECTIONS; i++) {
        if (g_slots[i].in_use) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT uint32_t ras_enum_connections(uint32_t *out_handles_ptr, uint32_t max_count) {
    uint32_t i;
    uint32_t total = 0u;
    for (i = 0u; i < RAS_MAX_CONNECTIONS; i++) {
        if (g_slots[i].in_use) {
            if (out_handles_ptr != (uint32_t *)0 && total < max_count) {
                out_handles_ptr[total] = g_slots[i].handle;
            }
            total++;
        }
    }
    return total;
}
