/*
 * NT 5.1 (Windows XP SP1) TAPI 3.0 core call state machine, canonical
 * telephone number parser, media/bearer validators, LINEERR/TAPI_E error
 * classifier, and call handle slot table ported from real NT 5.1 source
 * to freestanding C for wasm32.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - net/tapi/skywalker/tapi3/call.h:
 *       CALLFLAG_ACCEPTTOALERT (0x00000400), CCall::m_CallState (initial CS_IDLE).
 *   - net/tapi/skywalker/tapi3/call.cpp:
 *       CCall::ProcessNewCallState (lines 1846-2050):
 *         maps LINECALLSTATE_* and LINEDISCONNECTMODE_* to CALL_STATE and
 *         CALL_STATE_EVENT_CAUSE with CS_IDLE/CS_INPROGRESS/CS_CONNECTED/
 *         CS_DISCONNECTED/CS_OFFERING/CS_HOLD gating.
 *   - net/tapi/skywalker/tapi3/client.cpp:
 *       mapTAPIErrorCode (lines 15406-15830):
 *         maps LINEERR_* (0x80000001..0x80000061) to TAPI_E_* and COM HRESULTs.
 *   - public/sdk/inc/tapi3if.idl:
 *       enum CALL_STATE (CS_IDLE..CS_QUEUED, CS_LASTITEM = CS_QUEUED),
 *       enum CALL_STATE_EVENT_CAUSE (CEC_NONE..CEC_DISCONNECT_BLOCKED),
 *       TAPIMEDIATYPE_AUDIO (0x8), TAPIMEDIATYPE_DATAMODEM (0x10),
 *       TAPIMEDIATYPE_G3FAX (0x20), TAPIMEDIATYPE_VIDEO (0x8000),
 *       TAPIMEDIATYPE_MULTITRACK (0x10000).
 *   - public/sdk/inc/tapi.h:
 *       LINEBEARERMODE_VOICE..RESTRICTEDDATA (0x00000001..0x00000080),
 *       LINECALLSTATE_IDLE..UNKNOWN (0x00000001..0x00008000),
 *       LINEDISCONNECTMODE_NORMAL..CANCELLED (0x00000001..0x00080000),
 *       LINEERR_ALLOCATED..LINEERR_SERVICE_NOT_RUNNING (0x80000001..0x80000061).
 *   - public/sdk/inc/tapi3err.h:
 *       TAPI_E_NOTENOUGHMEMORY..TAPI_E_SERVICE_NOT_RUNNING (0x80040001..0x8004005A).
 *
 * Freestanding rules:
 *   - Zero imports (no memcpy, memset, or __multi3).
 *   - Static byte loops and static buffers (64 KiB wasm32 stack limit).
 *   - Exported integer params use uint8_t / uint32_t to avoid signext i8.
 *   - Plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- HRESULT constants ---- */

#define HR_S_OK                 0x00000000u
#define HR_S_FALSE              0x00000001u
#define HR_E_UNEXPECTED         0x8000FFFFu
#define HR_E_POINTER            0x80004003u
#define HR_E_FAIL               0x80004005u
#define HR_E_OUTOFMEMORY        0x8007000Eu
#define HR_E_INVALIDARG         0x80070057u

/* ---- CALL_STATE from public/sdk/inc/tapi3if.idl ---- */

#define CS_IDLE                 0u
#define CS_INPROGRESS           1u
#define CS_CONNECTED            2u
#define CS_DISCONNECTED         3u
#define CS_OFFERING             4u
#define CS_HOLD                 5u
#define CS_QUEUED               6u
#define CS_LASTITEM             6u
#define CS_STATE_COUNT          7u

/* ---- CALL_STATE_EVENT_CAUSE from public/sdk/inc/tapi3if.idl ---- */

#define CEC_NONE                    0u
#define CEC_DISCONNECT_NORMAL       1u
#define CEC_DISCONNECT_BUSY         2u
#define CEC_DISCONNECT_BADADDRESS   3u
#define CEC_DISCONNECT_NOANSWER     4u
#define CEC_DISCONNECT_CANCELLED    5u
#define CEC_DISCONNECT_REJECTED     6u
#define CEC_DISCONNECT_FAILED       7u
#define CEC_DISCONNECT_BLOCKED      8u

/* ---- Call flags from net/tapi/skywalker/tapi3/call.h ---- */

#define CALLFLAG_CONSULTCALL    0x00000008u
#define CALLFLAG_TRANSFCONSULT  0x00000010u
#define CALLFLAG_CONFCONSULT    0x00000020u
#define CALLFLAG_CALLINFODIRTY  0x00000040u
#define CALLFLAG_DONTEXPOSE     0x00000100u
#define CALLFLAG_NOTMYLINE      0x00000200u
#define CALLFLAG_ACCEPTTOALERT  0x00000400u

/* ---- LINECALLSTATE_* from public/sdk/inc/tapi.h ---- */

#define LINECALLSTATE_IDLE                  0x00000001u
#define LINECALLSTATE_OFFERING              0x00000002u
#define LINECALLSTATE_ACCEPTED              0x00000004u
#define LINECALLSTATE_DIALTONE              0x00000008u
#define LINECALLSTATE_DIALING               0x00000010u
#define LINECALLSTATE_RINGBACK              0x00000020u
#define LINECALLSTATE_BUSY                  0x00000040u
#define LINECALLSTATE_SPECIALINFO           0x00000080u
#define LINECALLSTATE_CONNECTED             0x00000100u
#define LINECALLSTATE_PROCEEDING            0x00000200u
#define LINECALLSTATE_ONHOLD                0x00000400u
#define LINECALLSTATE_CONFERENCED           0x00000800u
#define LINECALLSTATE_ONHOLDPENDCONF        0x00001000u
#define LINECALLSTATE_ONHOLDPENDTRANSFER    0x00002000u
#define LINECALLSTATE_DISCONNECTED          0x00004000u
#define LINECALLSTATE_UNKNOWN               0x00008000u

/* ---- LINEDISCONNECTMODE_* from public/sdk/inc/tapi.h ---- */

#define LINEDISCONNECTMODE_NORMAL           0x00000001u
#define LINEDISCONNECTMODE_UNKNOWN          0x00000002u
#define LINEDISCONNECTMODE_REJECT           0x00000004u
#define LINEDISCONNECTMODE_PICKUP           0x00000008u
#define LINEDISCONNECTMODE_FORWARDED        0x00000010u
#define LINEDISCONNECTMODE_BUSY             0x00000020u
#define LINEDISCONNECTMODE_NOANSWER         0x00000040u
#define LINEDISCONNECTMODE_BADADDRESS       0x00000080u
#define LINEDISCONNECTMODE_UNREACHABLE      0x00000100u
#define LINEDISCONNECTMODE_CONGESTION       0x00000200u
#define LINEDISCONNECTMODE_INCOMPATIBLE     0x00000400u
#define LINEDISCONNECTMODE_UNAVAIL          0x00000800u
#define LINEDISCONNECTMODE_NODIALTONE       0x00001000u
#define LINEDISCONNECTMODE_NUMBERCHANGED    0x00002000u
#define LINEDISCONNECTMODE_OUTOFORDER       0x00004000u
#define LINEDISCONNECTMODE_TEMPFAILURE      0x00008000u
#define LINEDISCONNECTMODE_QOSUNAVAIL       0x00010000u
#define LINEDISCONNECTMODE_BLOCKED          0x00020000u
#define LINEDISCONNECTMODE_DONOTDISTURB     0x00040000u
#define LINEDISCONNECTMODE_CANCELLED        0x00080000u

/* ---- TAPIMEDIATYPE_* from public/sdk/inc/tapi3if.idl ---- */

#define TAPIMEDIATYPE_AUDIO                 0x00000008u
#define TAPIMEDIATYPE_DATAMODEM             0x00000010u
#define TAPIMEDIATYPE_G3FAX                 0x00000020u
#define TAPIMEDIATYPE_VIDEO                 0x00008000u
#define TAPIMEDIATYPE_MULTITRACK            0x00010000u
#define TAPIMEDIATYPE_ALL_KNOWN             (TAPIMEDIATYPE_AUDIO | \
                                             TAPIMEDIATYPE_DATAMODEM | \
                                             TAPIMEDIATYPE_G3FAX | \
                                             TAPIMEDIATYPE_VIDEO | \
                                             TAPIMEDIATYPE_MULTITRACK)

/* ---- LINEBEARERMODE_* from public/sdk/inc/tapi.h ---- */

#define LINEBEARERMODE_VOICE                0x00000001u
#define LINEBEARERMODE_SPEECH               0x00000002u
#define LINEBEARERMODE_MULTIUSE             0x00000004u
#define LINEBEARERMODE_DATA                 0x00000008u
#define LINEBEARERMODE_ALTSPEECHDATA        0x00000010u
#define LINEBEARERMODE_NONCALLSIGNALING     0x00000020u
#define LINEBEARERMODE_PASSTHROUGH          0x00000040u
#define LINEBEARERMODE_RESTRICTEDDATA       0x00000080u
#define LINEBEARERMODE_ALL_KNOWN            0x000000FFu

/* ---- LINEERR_* from public/sdk/inc/tapi.h ---- */

#define LINEERR_ALLOCATED                   0x80000001u
#define LINEERR_BADDEVICEID                 0x80000002u
#define LINEERR_BEARERMODEUNAVAIL           0x80000003u
#define LINEERR_CALLUNAVAIL                 0x80000005u
#define LINEERR_COMPLETIONOVERRUN           0x80000006u
#define LINEERR_CONFERENCEFULL              0x80000007u
#define LINEERR_DIALBILLING                 0x80000008u
#define LINEERR_DIALDIALTONE                0x80000009u
#define LINEERR_DIALPROMPT                  0x8000000Au
#define LINEERR_DIALQUIET                   0x8000000Bu
#define LINEERR_INCOMPATIBLEAPIVERSION      0x8000000Cu
#define LINEERR_INCOMPATIBLEEXTVERSION      0x8000000Du
#define LINEERR_INIFILECORRUPT              0x8000000Eu
#define LINEERR_INUSE                       0x8000000Fu
#define LINEERR_INVALADDRESS                0x80000010u
#define LINEERR_INVALADDRESSID              0x80000011u
#define LINEERR_INVALADDRESSMODE            0x80000012u
#define LINEERR_INVALADDRESSSTATE           0x80000013u
#define LINEERR_INVALAPPHANDLE              0x80000014u
#define LINEERR_INVALAPPNAME                0x80000015u
#define LINEERR_INVALBEARERMODE             0x80000016u
#define LINEERR_INVALCALLCOMPLMODE          0x80000017u
#define LINEERR_INVALCALLHANDLE             0x80000018u
#define LINEERR_INVALCALLPARAMS             0x80000019u
#define LINEERR_INVALCALLPRIVILEGE          0x8000001Au
#define LINEERR_INVALCALLSELECT             0x8000001Bu
#define LINEERR_INVALCALLSTATE              0x8000001Cu
#define LINEERR_INVALCALLSTATELIST          0x8000001Du
#define LINEERR_INVALCARD                   0x8000001Eu
#define LINEERR_INVALCOMPLETIONID           0x8000001Fu
#define LINEERR_INVALCONFCALLHANDLE         0x80000020u
#define LINEERR_INVALCONSULTCALLHANDLE      0x80000021u
#define LINEERR_INVALCOUNTRYCODE            0x80000022u
#define LINEERR_INVALDEVICECLASS            0x80000023u
#define LINEERR_INVALDEVICEHANDLE           0x80000024u
#define LINEERR_INVALDIALPARAMS             0x80000025u
#define LINEERR_INVALDIGITLIST              0x80000026u
#define LINEERR_INVALDIGITMODE              0x80000027u
#define LINEERR_INVALDIGITS                 0x80000028u
#define LINEERR_INVALEXTVERSION             0x80000029u
#define LINEERR_INVALGROUPID                0x8000002Au
#define LINEERR_INVALLINEHANDLE             0x8000002Bu
#define LINEERR_INVALLINESTATE              0x8000002Cu
#define LINEERR_INVALLOCATION               0x8000002Du
#define LINEERR_INVALMEDIALIST              0x8000002Eu
#define LINEERR_INVALMEDIAMODE              0x8000002Fu
#define LINEERR_INVALMESSAGEID              0x80000030u
#define LINEERR_INVALPARAM                  0x80000032u
#define LINEERR_INVALPARKID                 0x80000033u
#define LINEERR_INVALPARKMODE               0x80000034u
#define LINEERR_INVALPOINTER                0x80000035u
#define LINEERR_INVALPRIVSELECT             0x80000036u
#define LINEERR_INVALRATE                   0x80000037u
#define LINEERR_INVALREQUESTMODE            0x80000038u
#define LINEERR_INVALTERMINALID             0x80000039u
#define LINEERR_INVALTERMINALMODE           0x8000003Au
#define LINEERR_INVALTIMEOUT                0x8000003Bu
#define LINEERR_INVALTONE                   0x8000003Cu
#define LINEERR_INVALTONELIST               0x8000003Du
#define LINEERR_INVALTONEMODE               0x8000003Eu
#define LINEERR_INVALTRANSFERMODE           0x8000003Fu
#define LINEERR_LINEMAPPERFAILED            0x80000040u
#define LINEERR_NOCONFERENCE                0x80000041u
#define LINEERR_NODEVICE                    0x80000042u
#define LINEERR_NODRIVER                    0x80000043u
#define LINEERR_NOMEM                       0x80000044u
#define LINEERR_NOREQUEST                   0x80000045u
#define LINEERR_NOTOWNER                    0x80000046u
#define LINEERR_NOTREGISTERED               0x80000047u
#define LINEERR_OPERATIONFAILED             0x80000048u
#define LINEERR_OPERATIONUNAVAIL            0x80000049u
#define LINEERR_RATEUNAVAIL                 0x8000004Au
#define LINEERR_RESOURCEUNAVAIL             0x8000004Bu
#define LINEERR_REQUESTOVERRUN              0x8000004Cu
#define LINEERR_STRUCTURETOOSMALL           0x8000004Du
#define LINEERR_TARGETNOTFOUND              0x8000004Eu
#define LINEERR_TARGETSELF                  0x8000004Fu
#define LINEERR_UNINITIALIZED               0x80000050u
#define LINEERR_USERUSERINFOTOOBIG          0x80000051u
#define LINEERR_REINIT                      0x80000052u
#define LINEERR_ADDRESSBLOCKED              0x80000053u
#define LINEERR_BILLINGREJECTED             0x80000054u
#define LINEERR_INVALFEATURE                0x80000055u
#define LINEERR_NOMULTIPLEINSTANCE          0x80000056u
#define LINEERR_INVALAGENTID                0x80000057u
#define LINEERR_INVALAGENTGROUP             0x80000058u
#define LINEERR_INVALPASSWORD               0x80000059u
#define LINEERR_INVALAGENTSTATE             0x8000005Au
#define LINEERR_INVALAGENTACTIVITY          0x8000005Bu
#define LINEERR_DIALVOICEDETECT             0x8000005Cu
#define LINEERR_USERCANCELLED               0x8000005Du
#define LINEERR_INVALADDRESSTYPE            0x8000005Eu
#define LINEERR_INVALAGENTSESSIONSTATE      0x8000005Fu
#define LINEERR_DISCONNECTED                0x80000060u
#define LINEERR_SERVICE_NOT_RUNNING         0x80000061u

/* ---- TAPI_E_* from public/sdk/inc/tapi3err.h ---- */

#define TAPI_E_NOTENOUGHMEMORY              0x80040001u
#define TAPI_E_NOITEMS                      0x80040002u
#define TAPI_E_NOTSUPPORTED                 0x80040003u
#define TAPI_E_INVALIDMEDIATYPE             0x80040004u
#define TAPI_E_OPERATIONFAILED              0x80040005u
#define TAPI_E_ALLOCATED                    0x80040006u
#define TAPI_E_CALLUNAVAIL                  0x80040007u
#define TAPI_E_COMPLETIONOVERRUN            0x80040008u
#define TAPI_E_CONFERENCEFULL               0x80040009u
#define TAPI_E_DIALMODIFIERNOTSUPPORTED     0x8004000Au
#define TAPI_E_INUSE                        0x8004000Bu
#define TAPI_E_INVALADDRESS                 0x8004000Cu
#define TAPI_E_INVALADDRESSSTATE            0x8004000Du
#define TAPI_E_INVALCALLPARAMS              0x8004000Eu
#define TAPI_E_INVALCALLPRIVILEGE           0x8004000Fu
#define TAPI_E_INVALCALLSTATE               0x80040010u
#define TAPI_E_INVALCARD                    0x80040011u
#define TAPI_E_INVALCOMPLETIONID            0x80040012u
#define TAPI_E_INVALCOUNTRYCODE             0x80040013u
#define TAPI_E_INVALDEVICECLASS             0x80040014u
#define TAPI_E_INVALDIALPARAMS              0x80040015u
#define TAPI_E_INVALDIGITS                  0x80040016u
#define TAPI_E_INVALGROUPID                 0x80040017u
#define TAPI_E_INVALLOCATION                0x80040018u
#define TAPI_E_INVALMESSAGEID               0x80040019u
#define TAPI_E_INVALPARKID                  0x8004001Au
#define TAPI_E_INVALRATE                    0x8004001Bu
#define TAPI_E_INVALTIMEOUT                 0x8004001Cu
#define TAPI_E_INVALTONE                    0x8004001Du
#define TAPI_E_INVALLIST                    0x8004001Eu
#define TAPI_E_INVALMODE                    0x8004001Fu
#define TAPI_E_NOCONFERENCE                 0x80040020u
#define TAPI_E_NODEVICE                     0x80040021u
#define TAPI_E_NOREQUEST                    0x80040022u
#define TAPI_E_NOTOWNER                     0x80040023u
#define TAPI_E_NOTREGISTERED                0x80040024u
#define TAPI_E_REQUESTOVERRUN               0x80040025u
#define TAPI_E_TARGETNOTFOUND               0x80040026u
#define TAPI_E_TARGETSELF                   0x80040027u
#define TAPI_E_USERUSERINFOTOOBIG           0x80040028u
#define TAPI_E_REINIT                       0x80040029u
#define TAPI_E_ADDRESSBLOCKED               0x8004002Au
#define TAPI_E_BILLINGREJECTED              0x8004002Bu
#define TAPI_E_INVALFEATURE                 0x8004002Cu
#define TAPI_E_CALLCENTER_INVALAGENTID      0x80040048u
#define TAPI_E_CALLCENTER_INVALAGENTGROUP   0x80040049u
#define TAPI_E_CALLCENTER_INVALPASSWORD     0x8004004Au
#define TAPI_E_CALLCENTER_INVALAGENTSTATE   0x8004004Bu
#define TAPI_E_CALLCENTER_INVALAGENTACTIVITY 0x8004004Cu
#define TAPI_E_REGISTRY_SETTING_CORRUPT     0x8004004Du
#define TAPI_E_INVALADDRESSTYPE             0x80040051u
#define TAPI_E_RESOURCEUNAVAIL              0x80040052u
#define TAPI_E_NODRIVER                     0x8004003Du
#define TAPI_E_SERVICE_NOT_RUNNING          0x8004005Au

/* ---- Static helpers (no libc imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t count) {
    uint32_t i;
    for (i = 0; i < count; i++) {
        dst[i] = 0;
    }
}

static uint8_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1u : 0u;
}

static uint8_t to_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

/* ---- Call state names ---- */

static const uint8_t *g_cs_names[CS_STATE_COUNT] = {
    (const uint8_t *)"CS_IDLE",
    (const uint8_t *)"CS_INPROGRESS",
    (const uint8_t *)"CS_CONNECTED",
    (const uint8_t *)"CS_DISCONNECTED",
    (const uint8_t *)"CS_OFFERING",
    (const uint8_t *)"CS_HOLD",
    (const uint8_t *)"CS_QUEUED"
};

static const uint32_t g_cs_name_lens[CS_STATE_COUNT] = {
    7u, 13u, 12u, 15u, 11u, 7u, 9u
};

WASM_EXPORT
uint32_t tapi3_call_state_name_ptr(uint32_t state) {
    if (state >= CS_STATE_COUNT) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)g_cs_names[state];
}

WASM_EXPORT
uint32_t tapi3_call_state_name_len(uint32_t state) {
    if (state >= CS_STATE_COUNT) {
        return 0u;
    }
    return g_cs_name_lens[state];
}

/*
 * Valid transition bitmask indexed by source CALL_STATE (0..6).
 * Matches CCall::ProcessNewCallState in net/tapi/skywalker/tapi3/call.cpp:
 *   - CS_IDLE:         INPROGRESS, CONNECTED, DISCONNECTED, OFFERING, HOLD, QUEUED
 *   - CS_INPROGRESS:   CONNECTED, DISCONNECTED, HOLD, QUEUED
 *   - CS_CONNECTED:    DISCONNECTED, HOLD, QUEUED
 *   - CS_DISCONNECTED: (terminal, none)
 *   - CS_OFFERING:     CONNECTED, DISCONNECTED, HOLD, QUEUED
 *   - CS_HOLD:         CONNECTED, DISCONNECTED, QUEUED
 *   - CS_QUEUED:       CONNECTED, DISCONNECTED, OFFERING, HOLD
 */
static const uint32_t g_transition_masks[CS_STATE_COUNT] = {
    (1u << CS_INPROGRESS) | (1u << CS_CONNECTED) | (1u << CS_DISCONNECTED) |
        (1u << CS_OFFERING) | (1u << CS_HOLD) | (1u << CS_QUEUED),
    (1u << CS_CONNECTED) | (1u << CS_DISCONNECTED) | (1u << CS_HOLD) |
        (1u << CS_QUEUED),
    (1u << CS_DISCONNECTED) | (1u << CS_HOLD) | (1u << CS_QUEUED),
    0u,
    (1u << CS_CONNECTED) | (1u << CS_DISCONNECTED) | (1u << CS_HOLD) |
        (1u << CS_QUEUED),
    (1u << CS_CONNECTED) | (1u << CS_DISCONNECTED) | (1u << CS_QUEUED),
    (1u << CS_CONNECTED) | (1u << CS_DISCONNECTED) | (1u << CS_OFFERING) |
        (1u << CS_HOLD)
};

WASM_EXPORT
uint32_t tapi3_transition_mask(uint32_t from_state) {
    if (from_state >= CS_STATE_COUNT) {
        return 0u;
    }
    return g_transition_masks[from_state];
}

WASM_EXPORT
uint32_t tapi3_can_transition(uint32_t from_state, uint32_t to_state) {
    if (from_state >= CS_STATE_COUNT || to_state >= CS_STATE_COUNT) {
        return 0u;
    }
    return ((g_transition_masks[from_state] >> to_state) & 1u);
}

/* ---- CCall::ProcessNewCallState port (call.cpp:1846-2050) ---- */

static uint32_t g_last_new_state = CS_IDLE;
static uint32_t g_last_cause = CEC_NONE;

static uint32_t map_disconnect_mode_to_cause(uint32_t dw_detail) {
    switch (dw_detail) {
        case LINEDISCONNECTMODE_REJECT:
            return CEC_DISCONNECT_REJECTED;
        case LINEDISCONNECTMODE_BUSY:
            return CEC_DISCONNECT_BUSY;
        case LINEDISCONNECTMODE_NOANSWER:
            return CEC_DISCONNECT_NOANSWER;
        case LINEDISCONNECTMODE_BLOCKED:
            return CEC_DISCONNECT_BLOCKED;
        case LINEDISCONNECTMODE_CONGESTION:
        case LINEDISCONNECTMODE_INCOMPATIBLE:
        case LINEDISCONNECTMODE_NODIALTONE:
        case LINEDISCONNECTMODE_UNAVAIL:
        case LINEDISCONNECTMODE_NUMBERCHANGED:
        case LINEDISCONNECTMODE_OUTOFORDER:
        case LINEDISCONNECTMODE_TEMPFAILURE:
        case LINEDISCONNECTMODE_QOSUNAVAIL:
        case LINEDISCONNECTMODE_DONOTDISTURB:
        case LINEDISCONNECTMODE_CANCELLED:
            return CEC_DISCONNECT_FAILED;
        case LINEDISCONNECTMODE_UNREACHABLE:
        case LINEDISCONNECTMODE_BADADDRESS:
            return CEC_DISCONNECT_BADADDRESS;
        case LINEDISCONNECTMODE_PICKUP:
        case LINEDISCONNECTMODE_FORWARDED:
        case LINEDISCONNECTMODE_NORMAL:
        case LINEDISCONNECTMODE_UNKNOWN:
        default:
            return CEC_DISCONNECT_NORMAL;
    }
}

WASM_EXPORT
uint32_t tapi3_process_new_call_state(
    uint32_t dw_call_state,
    uint32_t dw_detail,
    uint32_t current_state,
    uint32_t call_flags
) {
    uint32_t hr = HR_S_OK;
    uint32_t new_state = current_state;
    uint32_t cause = CEC_NONE;

    if (current_state >= CS_STATE_COUNT) {
        g_last_new_state = current_state;
        g_last_cause = CEC_NONE;
        return HR_E_INVALIDARG;
    }

    switch (dw_call_state) {
        case LINECALLSTATE_BUSY:
            dw_detail = LINEDISCONNECTMODE_BUSY;
            /* fall through, matching call.cpp line 1867 */
        case LINECALLSTATE_DISCONNECTED:
        case LINECALLSTATE_IDLE:
            new_state = CS_DISCONNECTED;
            cause = map_disconnect_mode_to_cause(dw_detail);
            break;

        case LINECALLSTATE_OFFERING:
            if (current_state == CS_IDLE) {
                if ((call_flags & CALLFLAG_ACCEPTTOALERT) == 0u) {
                    new_state = CS_OFFERING;
                } else {
                    hr = HR_S_FALSE;
                }
            } else {
                hr = HR_S_FALSE;
            }
            break;

        case LINECALLSTATE_ACCEPTED:
            if (current_state == CS_IDLE) {
                if ((call_flags & CALLFLAG_ACCEPTTOALERT) != 0u) {
                    new_state = CS_OFFERING;
                } else {
                    hr = HR_S_FALSE;
                }
            } else {
                hr = HR_S_FALSE;
            }
            break;

        case LINECALLSTATE_PROCEEDING:
        case LINECALLSTATE_RINGBACK:
        case LINECALLSTATE_DIALING:
        case LINECALLSTATE_DIALTONE:
            if (current_state == CS_IDLE) {
                new_state = CS_INPROGRESS;
            } else if (current_state == CS_INPROGRESS) {
                /* no change */
            } else {
                hr = HR_S_FALSE;
            }
            break;

        case LINECALLSTATE_CONFERENCED:
        case LINECALLSTATE_CONNECTED:
            if (current_state == CS_DISCONNECTED) {
                hr = HR_S_FALSE;
            } else {
                new_state = CS_CONNECTED;
            }
            break;

        case LINECALLSTATE_ONHOLDPENDCONF:
        case LINECALLSTATE_ONHOLD:
        case LINECALLSTATE_ONHOLDPENDTRANSFER:
            if (current_state != CS_HOLD) {
                new_state = CS_HOLD;
            }
            break;

        case LINECALLSTATE_SPECIALINFO:
            hr = HR_S_FALSE;
            break;

        case LINECALLSTATE_UNKNOWN:
            hr = HR_E_FAIL;
            break;

        default:
            break;
    }

    if (new_state == current_state) {
        if (hr == HR_S_OK) {
            hr = HR_S_FALSE;
        }
    }

    g_last_new_state = new_state;
    g_last_cause = cause;
    return hr;
}

WASM_EXPORT
uint32_t tapi3_get_last_state(void) {
    return g_last_new_state;
}

WASM_EXPORT
uint32_t tapi3_get_last_cause(void) {
    return g_last_cause;
}

/* ---- Canonical telephone number parser (ITU-T E.164) ---- */

#define TAPI3_PARSE_BUF_MAX     128u
#define TAPI3_SUBSCRIBER_MAX    32u
#define TAPI3_EXT_MAX           16u
#define TAPI3_AREA_MAX          16u
#define TAPI3_E164_MAX          20u
#define TAPI3_E164_MIN_DIGITS   4u
#define TAPI3_E164_MAX_DIGITS   15u

static uint8_t g_parse_in[TAPI3_PARSE_BUF_MAX];
static uint8_t g_area_str[TAPI3_AREA_MAX];
static uint8_t g_subscriber[TAPI3_SUBSCRIBER_MAX];
static uint8_t g_ext[TAPI3_EXT_MAX];
static uint8_t g_e164[TAPI3_E164_MAX];

static uint32_t g_country_code = 0u;
static uint32_t g_area_code = 0u;
static uint32_t g_area_len = 0u;
static uint32_t g_sub_len = 0u;
static uint32_t g_ext_len = 0u;
static uint32_t g_e164_len = 0u;
static uint32_t g_total_digits = 0u;
static uint32_t g_is_canonical = 0u;

static void clear_parse_result(void) {
    zero_bytes(g_area_str, TAPI3_AREA_MAX);
    zero_bytes(g_subscriber, TAPI3_SUBSCRIBER_MAX);
    zero_bytes(g_ext, TAPI3_EXT_MAX);
    zero_bytes(g_e164, TAPI3_E164_MAX);
    g_country_code = 0u;
    g_area_code = 0u;
    g_area_len = 0u;
    g_sub_len = 0u;
    g_ext_len = 0u;
    g_e164_len = 0u;
    g_total_digits = 0u;
    g_is_canonical = 0u;
}

WASM_EXPORT
uint32_t tapi3_get_parse_buf(void) {
    return (uint32_t)(uintptr_t)g_parse_in;
}

WASM_EXPORT
uint32_t tapi3_get_parse_buf_cap(void) {
    return TAPI3_PARSE_BUF_MAX;
}

/*
 * Parse canonical telephone number stored in src[0..len-1].
 * Accepts:
 *   "+1 (425) 555-0199"
 *   "+44 (20) 7946-0958 x123"
 *   "+1 (425) 555-0199 ext 42"
 *   "+1 (425) 555-0199;ext=99"
 *   "+14255550199"
 * Validates E.164 digit bounds (country code 1..3 digits, total 4..15 digits).
 */
static uint32_t parse_canonical_internal(const uint8_t *src, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t cc_digits = 0u;
    uint32_t e164_pos = 0u;

    clear_parse_result();

    if (len == 0u || len > TAPI3_PARSE_BUF_MAX) {
        return TAPI_E_INVALADDRESS;
    }

    /* Skip leading ASCII whitespace. */
    while (pos < len && (src[pos] == (uint8_t)' ' || src[pos] == (uint8_t)'\t')) {
        pos++;
    }
    if (pos >= len || src[pos] != (uint8_t)'+') {
        return TAPI_E_INVALADDRESS;
    }
    pos++; /* consume '+' */

    if (e164_pos < TAPI3_E164_MAX - 1u) {
        g_e164[e164_pos++] = (uint8_t)'+';
    }

    /*
     * Country code: 1..3 digits, first digit must be '1'..'9'.
     * For formatted canonical strings ("+1 (425) ...", "+44 20 ..."),
     * read up to the delimiter and reject >3 country code digits.
     * For unformatted E.164 ("+14255550199"), take 1 digit for NANP/7
     * or 2 digits otherwise so the remaining digits parse as subscriber.
     */
    if (pos >= len || !is_digit(src[pos]) || src[pos] == (uint8_t)'0') {
        return TAPI_E_INVALCOUNTRYCODE;
    }
    {
        uint32_t run_end = pos;
        uint32_t run_len;
        uint32_t cc_limit;
        while (run_end < len && is_digit(src[run_end])) {
            run_end++;
        }
        run_len = run_end - pos;
        if (run_len <= 3u) {
            cc_limit = run_len;
        } else if (run_end < len && (src[run_end] == (uint8_t)' ' ||
                                     src[run_end] == (uint8_t)'\t' ||
                                     src[run_end] == (uint8_t)'(' ||
                                     src[run_end] == (uint8_t)'-')) {
            return TAPI_E_INVALCOUNTRYCODE;
        } else if (src[pos] == (uint8_t)'1' || src[pos] == (uint8_t)'7') {
            cc_limit = 1u;
        } else {
            cc_limit = 2u;
        }

        while (cc_digits < cc_limit) {
            g_country_code = g_country_code * 10u + (uint32_t)(src[pos] - (uint8_t)'0');
            if (e164_pos < TAPI3_E164_MAX - 1u) {
                g_e164[e164_pos++] = src[pos];
            }
            cc_digits++;
            g_total_digits++;
            pos++;
        }
    }

    /* Skip spaces before optional area code. */
    while (pos < len && (src[pos] == (uint8_t)' ' || src[pos] == (uint8_t)'\t')) {
        pos++;
    }

    /* Optional parenthesized area code: "(425)". */
    if (pos < len && src[pos] == (uint8_t)'(') {
        pos++; /* consume '(' */
        while (pos < len && src[pos] != (uint8_t)')') {
            uint8_t c = src[pos];
            if (is_digit(c)) {
                if (g_area_len >= TAPI3_AREA_MAX - 1u) {
                    return TAPI_E_INVALADDRESS;
                }
                g_area_str[g_area_len++] = c;
                g_area_code = g_area_code * 10u + (uint32_t)(c - (uint8_t)'0');
                if (e164_pos < TAPI3_E164_MAX - 1u) {
                    g_e164[e164_pos++] = c;
                }
                g_total_digits++;
            } else if (c == (uint8_t)' ' || c == (uint8_t)'-') {
                /* tolerate spacing inside parens */
            } else {
                return TAPI_E_INVALDIGITS;
            }
            pos++;
        }
        if (pos >= len || src[pos] != (uint8_t)')' || g_area_len == 0u) {
            return TAPI_E_INVALADDRESS;
        }
        pos++; /* consume ')' */
    }

    /* Subscriber number digits and optional extension delimiter. */
    while (pos < len) {
        uint8_t c = src[pos];
        uint8_t lc = to_lower(c);

        if (is_digit(c)) {
            if (g_sub_len >= TAPI3_SUBSCRIBER_MAX - 1u) {
                return TAPI_E_INVALDIGITS;
            }
            g_subscriber[g_sub_len++] = c;
            if (e164_pos < TAPI3_E164_MAX - 1u) {
                g_e164[e164_pos++] = c;
            }
            g_total_digits++;
            pos++;
        } else if (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
                   c == (uint8_t)'-' || c == (uint8_t)'.') {
            pos++;
        } else if (lc == (uint8_t)'x' || c == (uint8_t)',') {
            pos++;
            break;
        } else if (lc == (uint8_t)'e' && pos + 2u < len &&
                   to_lower(src[pos + 1u]) == (uint8_t)'x' &&
                   to_lower(src[pos + 2u]) == (uint8_t)'t') {
            pos += 3u;
            break;
        } else if (c == (uint8_t)';' && pos + 4u < len &&
                   to_lower(src[pos + 1u]) == (uint8_t)'e' &&
                   to_lower(src[pos + 2u]) == (uint8_t)'x' &&
                   to_lower(src[pos + 3u]) == (uint8_t)'t' &&
                   src[pos + 4u] == (uint8_t)'=') {
            pos += 5u;
            break;
        } else {
            return TAPI_E_INVALDIGITS;
        }
    }

    /* Parse optional extension digits. */
    while (pos < len) {
        uint8_t c = src[pos];
        if (is_digit(c)) {
            if (g_ext_len >= TAPI3_EXT_MAX - 1u) {
                return TAPI_E_INVALDIGITS;
            }
            g_ext[g_ext_len++] = c;
            pos++;
        } else if (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
                   c == (uint8_t)':' || c == (uint8_t)'=' ||
                   c == (uint8_t)'.' || c == (uint8_t)'-') {
            pos++;
        } else {
            return TAPI_E_INVALDIGITS;
        }
    }

    if (g_sub_len == 0u) {
        return TAPI_E_INVALADDRESS;
    }

    /* Check E.164 digit length bounds (4..15 total digits excluding extension). */
    if (g_total_digits < TAPI3_E164_MIN_DIGITS ||
        g_total_digits > TAPI3_E164_MAX_DIGITS) {
        return TAPI_E_INVALADDRESS;
    }

    g_e164_len = e164_pos;
    g_is_canonical = 1u;
    return HR_S_OK;
}

WASM_EXPORT
uint32_t tapi3_parse_canonical(uint32_t len) {
    return parse_canonical_internal(g_parse_in, len);
}

WASM_EXPORT
uint32_t tapi3_get_country_code(void) { return g_country_code; }

WASM_EXPORT
uint32_t tapi3_get_area_code(void) { return g_area_code; }

WASM_EXPORT
uint32_t tapi3_get_area_str_ptr(void) { return (uint32_t)(uintptr_t)g_area_str; }

WASM_EXPORT
uint32_t tapi3_get_area_str_len(void) { return g_area_len; }

WASM_EXPORT
uint32_t tapi3_get_subscriber_ptr(void) { return (uint32_t)(uintptr_t)g_subscriber; }

WASM_EXPORT
uint32_t tapi3_get_subscriber_len(void) { return g_sub_len; }

WASM_EXPORT
uint32_t tapi3_get_ext_ptr(void) { return (uint32_t)(uintptr_t)g_ext; }

WASM_EXPORT
uint32_t tapi3_get_ext_len(void) { return g_ext_len; }

WASM_EXPORT
uint32_t tapi3_get_e164_ptr(void) { return (uint32_t)(uintptr_t)g_e164; }

WASM_EXPORT
uint32_t tapi3_get_e164_len(void) { return g_e164_len; }

WASM_EXPORT
uint32_t tapi3_get_total_digits(void) { return g_total_digits; }

WASM_EXPORT
uint32_t tapi3_get_is_canonical(void) { return g_is_canonical; }

/* ---- Address / media-type and bearer-mode validators ---- */

WASM_EXPORT
uint32_t tapi3_is_valid_media_type(uint32_t media_mask) {
    if (media_mask == 0u) {
        return 0u;
    }
    return ((media_mask & ~TAPIMEDIATYPE_ALL_KNOWN) == 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t tapi3_media_type_count(uint32_t media_mask) {
    uint32_t m = media_mask & TAPIMEDIATYPE_ALL_KNOWN;
    uint32_t count = 0u;
    while (m != 0u) {
        count += (m & 1u);
        m >>= 1u;
    }
    return count;
}

WASM_EXPORT
uint32_t tapi3_is_valid_bearer_mode(uint32_t bearer_mask) {
    if (bearer_mask == 0u) {
        return 0u;
    }
    return ((bearer_mask & ~LINEBEARERMODE_ALL_KNOWN) == 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t tapi3_is_voice_bearer(uint32_t bearer_mask) {
    const uint32_t voice_bits = LINEBEARERMODE_VOICE |
                                LINEBEARERMODE_SPEECH |
                                LINEBEARERMODE_ALTSPEECHDATA |
                                LINEBEARERMODE_MULTIUSE;
    if (!tapi3_is_valid_bearer_mode(bearer_mask)) {
        return 0u;
    }
    return ((bearer_mask & voice_bits) != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t tapi3_is_data_bearer(uint32_t bearer_mask) {
    const uint32_t data_bits = LINEBEARERMODE_DATA |
                               LINEBEARERMODE_RESTRICTEDDATA |
                               LINEBEARERMODE_ALTSPEECHDATA |
                               LINEBEARERMODE_MULTIUSE;
    if (!tapi3_is_valid_bearer_mode(bearer_mask)) {
        return 0u;
    }
    return ((bearer_mask & data_bits) != 0u) ? 1u : 0u;
}

WASM_EXPORT
uint32_t tapi3_media_bearer_compatible(uint32_t media_mask, uint32_t bearer_mask) {
    uint32_t needs_voice;
    uint32_t needs_data;

    if (!tapi3_is_valid_media_type(media_mask) ||
        !tapi3_is_valid_bearer_mode(bearer_mask)) {
        return 0u;
    }

    if ((bearer_mask & LINEBEARERMODE_MULTIUSE) != 0u ||
        (bearer_mask & LINEBEARERMODE_PASSTHROUGH) != 0u) {
        return 1u;
    }

    needs_voice = ((media_mask & TAPIMEDIATYPE_AUDIO) != 0u) ? 1u : 0u;
    needs_data = ((media_mask & (TAPIMEDIATYPE_DATAMODEM |
                                 TAPIMEDIATYPE_G3FAX |
                                 TAPIMEDIATYPE_VIDEO)) != 0u) ? 1u : 0u;

    if (needs_voice && !tapi3_is_voice_bearer(bearer_mask)) {
        return 0u;
    }
    if (needs_data && !tapi3_is_data_bearer(bearer_mask)) {
        return 0u;
    }
    return 1u;
}

/* ---- LINEERR_* <-> TAPI_E_* classifier (client.cpp:15406-15830) ---- */

WASM_EXPORT
uint32_t tapi3_map_lineerr_to_hresult(uint32_t line_err) {
    if (line_err == 0u) {
        return HR_S_OK;
    }
    /* Positive values are async request IDs in TAPI 2/3. */
    if ((line_err & 0x80000000u) == 0u) {
        return line_err;
    }

    switch (line_err) {
        case LINEERR_INVALAPPHANDLE:
        case LINEERR_INVALCALLHANDLE:
        case LINEERR_INVALCONFCALLHANDLE:
        case LINEERR_INVALCONSULTCALLHANDLE:
        case LINEERR_INVALDEVICEHANDLE:
        case LINEERR_INVALLINEHANDLE:
        case LINEERR_BADDEVICEID:
        case LINEERR_INCOMPATIBLEAPIVERSION:
        case LINEERR_INVALADDRESSID:
        case LINEERR_INVALADDRESSMODE:
        case LINEERR_INVALAPPNAME:
        case LINEERR_INVALCALLSELECT:
        case LINEERR_INVALEXTVERSION:
        case LINEERR_INVALTERMINALID:
        case LINEERR_INVALTERMINALMODE:
        case LINEERR_LINEMAPPERFAILED:
        case LINEERR_UNINITIALIZED:
        case LINEERR_NOMULTIPLEINSTANCE:
        case LINEERR_STRUCTURETOOSMALL:
            return HR_E_UNEXPECTED;

        case LINEERR_INIFILECORRUPT:
            return TAPI_E_REGISTRY_SETTING_CORRUPT;

        case LINEERR_INVALPOINTER:
            return HR_E_POINTER;

        case LINEERR_OPERATIONFAILED:
        case LINEERR_INCOMPATIBLEEXTVERSION:
            return TAPI_E_OPERATIONFAILED;

        case LINEERR_ALLOCATED:
            return TAPI_E_ALLOCATED;

        case LINEERR_BEARERMODEUNAVAIL:
        case LINEERR_INVALBEARERMODE:
        case LINEERR_INVALCALLCOMPLMODE:
        case LINEERR_INVALDIGITMODE:
        case LINEERR_INVALPARKMODE:
        case LINEERR_INVALREQUESTMODE:
        case LINEERR_INVALTONEMODE:
        case LINEERR_INVALTRANSFERMODE:
            return TAPI_E_INVALMODE;

        case LINEERR_CALLUNAVAIL:
            return TAPI_E_CALLUNAVAIL;

        case LINEERR_COMPLETIONOVERRUN:
            return TAPI_E_COMPLETIONOVERRUN;

        case LINEERR_CONFERENCEFULL:
            return TAPI_E_CONFERENCEFULL;

        case LINEERR_DIALBILLING:
        case LINEERR_DIALDIALTONE:
        case LINEERR_DIALPROMPT:
        case LINEERR_DIALQUIET:
        case LINEERR_DIALVOICEDETECT:
            return TAPI_E_DIALMODIFIERNOTSUPPORTED;

        case LINEERR_RESOURCEUNAVAIL:
            return TAPI_E_RESOURCEUNAVAIL;

        case LINEERR_INUSE:
            return TAPI_E_INUSE;

        case LINEERR_INVALADDRESS:
            return TAPI_E_INVALADDRESS;

        case LINEERR_INVALADDRESSSTATE:
        case LINEERR_INVALLINESTATE:
            return TAPI_E_INVALADDRESSSTATE;

        case LINEERR_INVALADDRESSTYPE:
            return TAPI_E_INVALADDRESSTYPE;

        case LINEERR_INVALCALLPARAMS:
            return TAPI_E_INVALCALLPARAMS;

        case LINEERR_INVALCALLPRIVILEGE:
        case LINEERR_INVALPRIVSELECT:
            return TAPI_E_INVALCALLPRIVILEGE;

        case LINEERR_INVALCALLSTATE:
            return TAPI_E_INVALCALLSTATE;

        case LINEERR_INVALCALLSTATELIST:
        case LINEERR_INVALDIGITLIST:
        case LINEERR_INVALMEDIALIST:
        case LINEERR_INVALTONELIST:
            return TAPI_E_INVALLIST;

        case LINEERR_INVALCARD:
            return TAPI_E_INVALCARD;

        case LINEERR_INVALCOMPLETIONID:
            return TAPI_E_INVALCOMPLETIONID;

        case LINEERR_INVALCOUNTRYCODE:
            return TAPI_E_INVALCOUNTRYCODE;

        case LINEERR_INVALDEVICECLASS:
            return TAPI_E_INVALDEVICECLASS;

        case LINEERR_INVALDIALPARAMS:
            return TAPI_E_INVALDIALPARAMS;

        case LINEERR_INVALDIGITS:
            return TAPI_E_INVALDIGITS;

        case LINEERR_INVALGROUPID:
            return TAPI_E_INVALGROUPID;

        case LINEERR_INVALLOCATION:
            return TAPI_E_INVALLOCATION;

        case LINEERR_INVALMEDIAMODE:
            return TAPI_E_INVALIDMEDIATYPE;

        case LINEERR_INVALMESSAGEID:
            return TAPI_E_INVALMESSAGEID;

        case LINEERR_INVALPARAM:
            return HR_E_INVALIDARG;

        case LINEERR_INVALPARKID:
            return TAPI_E_INVALPARKID;

        case LINEERR_INVALRATE:
        case LINEERR_RATEUNAVAIL:
            return TAPI_E_INVALRATE;

        case LINEERR_INVALTIMEOUT:
            return TAPI_E_INVALTIMEOUT;

        case LINEERR_INVALTONE:
            return TAPI_E_INVALTONE;

        case LINEERR_NOCONFERENCE:
            return TAPI_E_NOCONFERENCE;

        case LINEERR_NODEVICE:
            return TAPI_E_NODEVICE;

        case LINEERR_NODRIVER:
            return TAPI_E_NODRIVER;

        case LINEERR_NOMEM:
            return HR_E_OUTOFMEMORY;

        case LINEERR_NOREQUEST:
            return TAPI_E_NOREQUEST;

        case LINEERR_NOTOWNER:
            return TAPI_E_NOTOWNER;

        case LINEERR_NOTREGISTERED:
            return TAPI_E_NOTREGISTERED;

        case LINEERR_OPERATIONUNAVAIL:
            return TAPI_E_NOTSUPPORTED;

        case LINEERR_REQUESTOVERRUN:
            return TAPI_E_REQUESTOVERRUN;

        case LINEERR_SERVICE_NOT_RUNNING:
            return TAPI_E_SERVICE_NOT_RUNNING;

        case LINEERR_TARGETNOTFOUND:
            return TAPI_E_TARGETNOTFOUND;

        case LINEERR_TARGETSELF:
            return TAPI_E_TARGETSELF;

        case LINEERR_USERUSERINFOTOOBIG:
            return TAPI_E_USERUSERINFOTOOBIG;

        case LINEERR_REINIT:
            return TAPI_E_REINIT;

        case LINEERR_ADDRESSBLOCKED:
            return TAPI_E_ADDRESSBLOCKED;

        case LINEERR_BILLINGREJECTED:
            return TAPI_E_BILLINGREJECTED;

        case LINEERR_INVALFEATURE:
            return TAPI_E_INVALFEATURE;

        case LINEERR_INVALAGENTID:
            return TAPI_E_CALLCENTER_INVALAGENTID;

        case LINEERR_INVALAGENTGROUP:
            return TAPI_E_CALLCENTER_INVALAGENTGROUP;

        case LINEERR_INVALPASSWORD:
            return TAPI_E_CALLCENTER_INVALPASSWORD;

        case LINEERR_INVALAGENTSTATE:
            return TAPI_E_CALLCENTER_INVALAGENTSTATE;

        case LINEERR_INVALAGENTACTIVITY:
            return TAPI_E_CALLCENTER_INVALAGENTACTIVITY;

        default:
            return HR_E_FAIL;
    }
}

WASM_EXPORT
uint32_t tapi3_hresult_to_lineerr(uint32_t hr) {
    switch (hr) {
        case HR_S_OK:                           return 0u;
        case HR_E_POINTER:                      return LINEERR_INVALPOINTER;
        case HR_E_INVALIDARG:                   return LINEERR_INVALPARAM;
        case HR_E_OUTOFMEMORY:                  return LINEERR_NOMEM;
        case TAPI_E_NOTSUPPORTED:               return LINEERR_OPERATIONUNAVAIL;
        case TAPI_E_INVALIDMEDIATYPE:           return LINEERR_INVALMEDIAMODE;
        case TAPI_E_OPERATIONFAILED:            return LINEERR_OPERATIONFAILED;
        case TAPI_E_ALLOCATED:                  return LINEERR_ALLOCATED;
        case TAPI_E_CALLUNAVAIL:                return LINEERR_CALLUNAVAIL;
        case TAPI_E_COMPLETIONOVERRUN:          return LINEERR_COMPLETIONOVERRUN;
        case TAPI_E_CONFERENCEFULL:             return LINEERR_CONFERENCEFULL;
        case TAPI_E_DIALMODIFIERNOTSUPPORTED:   return LINEERR_DIALBILLING;
        case TAPI_E_INUSE:                      return LINEERR_INUSE;
        case TAPI_E_INVALADDRESS:               return LINEERR_INVALADDRESS;
        case TAPI_E_INVALADDRESSSTATE:          return LINEERR_INVALADDRESSSTATE;
        case TAPI_E_INVALADDRESSTYPE:           return LINEERR_INVALADDRESSTYPE;
        case TAPI_E_INVALCALLPARAMS:            return LINEERR_INVALCALLPARAMS;
        case TAPI_E_INVALCALLPRIVILEGE:         return LINEERR_INVALCALLPRIVILEGE;
        case TAPI_E_INVALCALLSTATE:             return LINEERR_INVALCALLSTATE;
        case TAPI_E_INVALCARD:                  return LINEERR_INVALCARD;
        case TAPI_E_INVALCOMPLETIONID:          return LINEERR_INVALCOMPLETIONID;
        case TAPI_E_INVALCOUNTRYCODE:           return LINEERR_INVALCOUNTRYCODE;
        case TAPI_E_INVALDEVICECLASS:           return LINEERR_INVALDEVICECLASS;
        case TAPI_E_INVALDIALPARAMS:            return LINEERR_INVALDIALPARAMS;
        case TAPI_E_INVALDIGITS:                return LINEERR_INVALDIGITS;
        case TAPI_E_INVALGROUPID:               return LINEERR_INVALGROUPID;
        case TAPI_E_INVALLOCATION:              return LINEERR_INVALLOCATION;
        case TAPI_E_INVALMESSAGEID:             return LINEERR_INVALMESSAGEID;
        case TAPI_E_INVALPARKID:                return LINEERR_INVALPARKID;
        case TAPI_E_INVALRATE:                  return LINEERR_INVALRATE;
        case TAPI_E_INVALTIMEOUT:               return LINEERR_INVALTIMEOUT;
        case TAPI_E_INVALTONE:                  return LINEERR_INVALTONE;
        case TAPI_E_INVALMODE:                  return LINEERR_INVALBEARERMODE;
        case TAPI_E_NOCONFERENCE:               return LINEERR_NOCONFERENCE;
        case TAPI_E_NODEVICE:                   return LINEERR_NODEVICE;
        case TAPI_E_NODRIVER:                   return LINEERR_NODRIVER;
        case TAPI_E_NOREQUEST:                  return LINEERR_NOREQUEST;
        case TAPI_E_NOTOWNER:                   return LINEERR_NOTOWNER;
        case TAPI_E_NOTREGISTERED:              return LINEERR_NOTREGISTERED;
        case TAPI_E_REQUESTOVERRUN:             return LINEERR_REQUESTOVERRUN;
        case TAPI_E_RESOURCEUNAVAIL:            return LINEERR_RESOURCEUNAVAIL;
        case TAPI_E_TARGETNOTFOUND:             return LINEERR_TARGETNOTFOUND;
        case TAPI_E_TARGETSELF:                 return LINEERR_TARGETSELF;
        case TAPI_E_USERUSERINFOTOOBIG:         return LINEERR_USERUSERINFOTOOBIG;
        case TAPI_E_REINIT:                     return LINEERR_REINIT;
        case TAPI_E_ADDRESSBLOCKED:             return LINEERR_ADDRESSBLOCKED;
        case TAPI_E_BILLINGREJECTED:            return LINEERR_BILLINGREJECTED;
        case TAPI_E_INVALFEATURE:               return LINEERR_INVALFEATURE;
        case TAPI_E_REGISTRY_SETTING_CORRUPT:   return LINEERR_INIFILECORRUPT;
        case TAPI_E_CALLCENTER_INVALAGENTID:    return LINEERR_INVALAGENTID;
        case TAPI_E_CALLCENTER_INVALAGENTGROUP: return LINEERR_INVALAGENTGROUP;
        case TAPI_E_CALLCENTER_INVALPASSWORD:   return LINEERR_INVALPASSWORD;
        case TAPI_E_CALLCENTER_INVALAGENTSTATE: return LINEERR_INVALAGENTSTATE;
        case TAPI_E_CALLCENTER_INVALAGENTACTIVITY: return LINEERR_INVALAGENTACTIVITY;
        case TAPI_E_SERVICE_NOT_RUNNING:        return LINEERR_SERVICE_NOT_RUNNING;
        default:                                return LINEERR_OPERATIONFAILED;
    }
}

WASM_EXPORT
uint32_t tapi3_is_lineerr(uint32_t code) {
    /* Valid LINEERR_* span 0x80000001..0x80000061, skipping unused 0x04 and 0x31. */
    if (code >= LINEERR_ALLOCATED && code <= LINEERR_DISCONNECTED) {
        if (code == 0x80000004u || code == 0x80000031u) {
            return 0u;
        }
        return 1u;
    }
    if (code == LINEERR_SERVICE_NOT_RUNNING) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT
uint32_t tapi3_is_tapi_hresult(uint32_t hr) {
    return (hr >= TAPI_E_NOTENOUGHMEMORY && hr <= TAPI_E_SERVICE_NOT_RUNNING) ? 1u : 0u;
}

/*
 * Returns error class:
 *   0 = success (S_OK)
 *   1 = async request id (positive non-zero)
 *   2 = LINEERR_*
 *   3 = TAPI_E_* HRESULT
 *   4 = other COM failure HRESULT (high bit set)
 */
WASM_EXPORT
uint32_t tapi3_error_class(uint32_t code) {
    if (code == 0u) {
        return 0u;
    }
    if ((code & 0x80000000u) == 0u) {
        return 1u;
    }
    if (tapi3_is_lineerr(code)) {
        return 2u;
    }
    if (tapi3_is_tapi_hresult(code)) {
        return 3u;
    }
    return 4u;
}

/* ---- Call handle slot table (up to 16 calls) ---- */

#define TAPI3_MAX_CALLS         16u

typedef struct {
    uint32_t in_use;
    uint32_t state;
    uint32_t prev_state;
    uint32_t cause;
    uint32_t media_type;
    uint32_t bearer_mode;
    uint32_t call_flags;
} TapiCallSlot;

static TapiCallSlot g_calls[TAPI3_MAX_CALLS];
static uint32_t g_last_error = HR_S_OK;

static TapiCallSlot *get_call_slot(uint32_t handle) {
    if (handle == 0u || handle > TAPI3_MAX_CALLS) {
        return (TapiCallSlot *)0;
    }
    if (g_calls[handle - 1u].in_use == 0u) {
        return (TapiCallSlot *)0;
    }
    return &g_calls[handle - 1u];
}

WASM_EXPORT
void tapi3_reset(void) {
    uint32_t i;
    for (i = 0; i < TAPI3_MAX_CALLS; i++) {
        g_calls[i].in_use = 0u;
        g_calls[i].state = CS_IDLE;
        g_calls[i].prev_state = CS_IDLE;
        g_calls[i].cause = CEC_NONE;
        g_calls[i].media_type = 0u;
        g_calls[i].bearer_mode = 0u;
        g_calls[i].call_flags = 0u;
    }
    clear_parse_result();
    zero_bytes(g_parse_in, TAPI3_PARSE_BUF_MAX);
    g_last_new_state = CS_IDLE;
    g_last_cause = CEC_NONE;
    g_last_error = HR_S_OK;
}

WASM_EXPORT
uint32_t tapi3_get_last_error(void) {
    return g_last_error;
}

WASM_EXPORT
uint32_t tapi3_call_create(uint32_t media_type, uint32_t bearer_mode, uint32_t call_flags) {
    uint32_t i;

    if (!tapi3_is_valid_media_type(media_type)) {
        g_last_error = TAPI_E_INVALIDMEDIATYPE;
        return 0u;
    }
    if (!tapi3_is_valid_bearer_mode(bearer_mode)) {
        g_last_error = TAPI_E_INVALMODE;
        return 0u;
    }

    for (i = 0; i < TAPI3_MAX_CALLS; i++) {
        if (g_calls[i].in_use == 0u) {
            g_calls[i].in_use = 1u;
            g_calls[i].state = CS_IDLE;
            g_calls[i].prev_state = CS_IDLE;
            g_calls[i].cause = CEC_NONE;
            g_calls[i].media_type = media_type;
            g_calls[i].bearer_mode = bearer_mode;
            g_calls[i].call_flags = call_flags;
            g_last_error = HR_S_OK;
            return i + 1u;
        }
    }

    g_last_error = TAPI_E_CALLUNAVAIL;
    return 0u;
}

WASM_EXPORT
uint32_t tapi3_call_release(uint32_t handle) {
    TapiCallSlot *slot = get_call_slot(handle);
    if (slot == (TapiCallSlot *)0) {
        g_last_error = HR_E_UNEXPECTED;
        return HR_E_UNEXPECTED;
    }
    slot->in_use = 0u;
    slot->state = CS_IDLE;
    slot->prev_state = CS_IDLE;
    slot->cause = CEC_NONE;
    slot->media_type = 0u;
    slot->bearer_mode = 0u;
    slot->call_flags = 0u;
    g_last_error = HR_S_OK;
    return HR_S_OK;
}

WASM_EXPORT
uint32_t tapi3_call_get_state(uint32_t handle) {
    TapiCallSlot *slot = get_call_slot(handle);
    if (slot == (TapiCallSlot *)0) {
        g_last_error = HR_E_UNEXPECTED;
        return 0xFFFFFFFFu;
    }
    g_last_error = HR_S_OK;
    return slot->state;
}

WASM_EXPORT
uint32_t tapi3_call_get_cause(uint32_t handle) {
    TapiCallSlot *slot = get_call_slot(handle);
    if (slot == (TapiCallSlot *)0) {
        g_last_error = HR_E_UNEXPECTED;
        return CEC_NONE;
    }
    g_last_error = HR_S_OK;
    return slot->cause;
}

WASM_EXPORT
uint32_t tapi3_call_get_media_type(uint32_t handle) {
    TapiCallSlot *slot = get_call_slot(handle);
    if (slot == (TapiCallSlot *)0) {
        g_last_error = HR_E_UNEXPECTED;
        return 0u;
    }
    g_last_error = HR_S_OK;
    return slot->media_type;
}

WASM_EXPORT
uint32_t tapi3_call_get_bearer_mode(uint32_t handle) {
    TapiCallSlot *slot = get_call_slot(handle);
    if (slot == (TapiCallSlot *)0) {
        g_last_error = HR_E_UNEXPECTED;
        return 0u;
    }
    g_last_error = HR_S_OK;
    return slot->bearer_mode;
}

WASM_EXPORT
uint32_t tapi3_call_get_prev_state(uint32_t handle) {
    TapiCallSlot *slot = get_call_slot(handle);
    if (slot == (TapiCallSlot *)0) {
        g_last_error = HR_E_UNEXPECTED;
        return 0xFFFFFFFFu;
    }
    g_last_error = HR_S_OK;
    return slot->prev_state;
}

WASM_EXPORT
uint32_t tapi3_call_get_active_count(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0; i < TAPI3_MAX_CALLS; i++) {
        if (g_calls[i].in_use != 0u) {
            count++;
        }
    }
    return count;
}

WASM_EXPORT
uint32_t tapi3_call_transition(uint32_t handle, uint32_t new_state) {
    TapiCallSlot *slot = get_call_slot(handle);
    if (slot == (TapiCallSlot *)0) {
        g_last_error = HR_E_UNEXPECTED;
        return HR_E_UNEXPECTED;
    }
    if (new_state >= CS_STATE_COUNT) {
        g_last_error = TAPI_E_INVALCALLSTATE;
        return TAPI_E_INVALCALLSTATE;
    }
    if (slot->state == new_state) {
        g_last_error = HR_S_FALSE;
        return HR_S_FALSE;
    }
    if (!tapi3_can_transition(slot->state, new_state)) {
        g_last_error = TAPI_E_INVALCALLSTATE;
        return TAPI_E_INVALCALLSTATE;
    }
    slot->prev_state = slot->state;
    slot->state = new_state;
    if (new_state != CS_DISCONNECTED) {
        slot->cause = CEC_NONE;
    }
    g_last_error = HR_S_OK;
    return HR_S_OK;
}

WASM_EXPORT
uint32_t tapi3_call_process_line_state(
    uint32_t handle,
    uint32_t dw_call_state,
    uint32_t dw_detail
) {
    TapiCallSlot *slot = get_call_slot(handle);
    uint32_t hr;

    if (slot == (TapiCallSlot *)0) {
        g_last_error = HR_E_UNEXPECTED;
        return HR_E_UNEXPECTED;
    }

    hr = tapi3_process_new_call_state(dw_call_state, dw_detail, slot->state, slot->call_flags);
    if (hr == HR_S_OK) {
        slot->prev_state = slot->state;
        slot->state = g_last_new_state;
        slot->cause = g_last_cause;
    }
    g_last_error = hr;
    return hr;
}

WASM_EXPORT
uint32_t tapi3_call_hold(uint32_t handle) {
    TapiCallSlot *slot = get_call_slot(handle);
    if (slot == (TapiCallSlot *)0) {
        g_last_error = HR_E_UNEXPECTED;
        return HR_E_UNEXPECTED;
    }
    if (slot->state != CS_CONNECTED) {
        g_last_error = TAPI_E_INVALCALLSTATE;
        return TAPI_E_INVALCALLSTATE;
    }
    slot->prev_state = slot->state;
    slot->state = CS_HOLD;
    g_last_error = HR_S_OK;
    return HR_S_OK;
}

WASM_EXPORT
uint32_t tapi3_call_unhold(uint32_t handle) {
    TapiCallSlot *slot = get_call_slot(handle);
    if (slot == (TapiCallSlot *)0) {
        g_last_error = HR_E_UNEXPECTED;
        return HR_E_UNEXPECTED;
    }
    if (slot->state != CS_HOLD) {
        g_last_error = TAPI_E_INVALCALLSTATE;
        return TAPI_E_INVALCALLSTATE;
    }
    slot->state = (slot->prev_state < CS_STATE_COUNT && slot->prev_state != CS_HOLD &&
                   slot->prev_state != CS_DISCONNECTED)
                  ? slot->prev_state
                  : CS_CONNECTED;
    slot->prev_state = CS_HOLD;
    g_last_error = HR_S_OK;
    return HR_S_OK;
}

WASM_EXPORT
uint32_t tapi3_call_disconnect(uint32_t handle, uint32_t disconnect_mode) {
    TapiCallSlot *slot = get_call_slot(handle);
    if (slot == (TapiCallSlot *)0) {
        g_last_error = HR_E_UNEXPECTED;
        return HR_E_UNEXPECTED;
    }
    if (slot->state == CS_DISCONNECTED) {
        g_last_error = HR_S_FALSE;
        return HR_S_FALSE;
    }
    slot->prev_state = slot->state;
    slot->state = CS_DISCONNECTED;
    slot->cause = map_disconnect_mode_to_cause(disconnect_mode);
    g_last_error = HR_S_OK;
    return HR_S_OK;
}
