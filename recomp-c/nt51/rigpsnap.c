/*
 * Standalone freestanding C port of NT 5.1 Remote Installation Group Policy
 * Snap-in (rigpsnap.dll) core constants, policy encoding/decoding, namespace
 * layout state, and registry/file path formatting.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/remoteboot/rigpsnap/:
 *   - rigpsnap.h   : CLSID_GPTRemoteInstall, NODEID_RemoteInstall, CLSID_RIClientExtension
 *   - compdata.h   : CComponentData, CComponentDataCF layout/lifecycle constants
 *   - compdata.cpp : EnumerateScopePane, GetDisplayInfo, CompareObjects, GetHelpTopic
 *   - snapin.h     : CSnapIn state (m_nColumnSize, m_lViewMode, ChoiceDlgProc)
 *   - snapin.cpp   : g_ChoiceOptions, ChoiceDlgProc, oscfilter.ini, QueryPagesFor,
 *                    CreatePropertyPages, RIGPSNAP_HELP_TOPIC
 *   - layout.h     : NUM_NAMESPACE_ITEMS, MAX_DISPLAYNAME_SIZE, RESULTITEM, NAMESPACEITEM
 *   - layout.cpp   : g_Undefined, g_Samples, g_NameSpace, InitNameSpace
 *   - resource.h   : IDS_*, IDD_*, IDC_R_* control IDs
 *   - rigpsnap.rc  : string table values ("OSAUTO", "CUSTOM", "RESTART", "TOOLS", etc.)
 *   - rigpsnap.cpp : szSnapInLocation, DllRegisterServer/DllUnregisterServer key paths
 *   - util.cpp     : CheckSlash, RegCleanUpValue parent-key slash walk
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* --- Constants from layout.h --- */
#define NUM_NAMESPACE_ITEMS 2u
#define MAX_DISPLAYNAME_SIZE 100u

/* --- Constants from resource.h --- */
#define IDS_SAMPLES 1u
#define IDS_SNAPIN_NAME 1u
#define IDS_CHOICEOSC 8u
#define IDS_AUTO 21u
#define IDS_CUSTOM 22u
#define IDS_RESTART 23u
#define IDS_TOOLS 24u
#define IDS_NAME 25u

#define IDD_SCREEN 100u
#define IDD_README 101u

#define IDC_FIRST_RADIO_BUTTON 1000u
#define IDC_R_AUTO_ALLOW 1001u
#define IDC_R_AUTO_DONTCARE 1002u
#define IDC_R_AUTO_DENY 1003u
#define IDC_R_CUST_ALLOW 1004u
#define IDC_R_CUST_DONTCARE 1005u
#define IDC_R_CUST_DENY 1006u
#define IDC_R_RESTART_ALLOW 1007u
#define IDC_R_RESTART_DONTCARE 1008u
#define IDC_R_RESTART_DENY 1009u
#define IDC_R_TOOLS_ALLOW 1010u
#define IDC_R_TOOLS_DONTCARE 1011u
#define IDC_R_TOOLS_DENY 1012u
#define IDC_LAST_RADIO_BUTTON 1013u

/* --- Choice option indices and policy values from snapin.cpp --- */
#define CHOICE_OPT_AUTO 0u
#define CHOICE_OPT_CUSTOM 1u
#define CHOICE_OPT_RESTART 2u
#define CHOICE_OPT_TOOLS 3u
#define CHOICE_OPT_COUNT 4u

#define CHOICE_VAL_DONTCARE (-1)
#define CHOICE_VAL_DENY 0
#define CHOICE_VAL_ALLOW 1

/* --- Snap-in view/COM constants from snapin.cpp and compdata.cpp --- */
#define SNAPIN_DEFAULT_COLUMN_SIZE 180
#define SNAPIN_LVS_ICON 0
#define CCT_SCOPE 0u
#define CCT_RESULT 1u
#define S_OK_CODE 0
#define S_FALSE_CODE 1
#define E_POINTER_CODE (-2147467261)
#define E_INVALIDARG_CODE (-2147024809)

/* --- Registry path kinds from rigpsnap.cpp and compdata.cpp --- */
#define REGPATH_CLSID 0u
#define REGPATH_INPROC 1u
#define REGPATH_MMC_SNAPIN 2u
#define REGPATH_MMC_SNAPIN_NODETYPE 3u
#define REGPATH_MMC_NODETYPE 4u
#define REGPATH_MMC_USER_EXT_NS 5u
#define REGPATH_SNAPIN_DLL 6u
#define REGPATH_HELP_CHM 7u
#define REGPATH_HELP_TOPIC 8u

/* --- GUID IDs from rigpsnap.h --- */
#define GUID_CLSID_GPT_REMOTE_INSTALL 0u
#define GUID_NODEID_REMOTE_INSTALL 1u
#define GUID_CLSID_RI_CLIENT_EXT 2u

/* --- Buffer sizing (static, no heap) --- */
#define IO_BUF_SIZE 1024u
#define PATH_BUF_SIZE 520u /* 2 * MAX_PATH from util.cpp RegDelnode/RegCleanUpValue */

/* --- Structures matching rigpsnap.h / layout.h / snapin.cpp --- */
typedef struct {
    uint32_t data1;
    uint16_t data2;
    uint16_t data3;
    uint8_t data4[8];
} RiGuid;

typedef struct {
    uint32_t dwCtlIdAllow;
    uint32_t dwCtlIdDontCare;
    uint32_t dwCtlIdDeny;
    uint32_t dwValId;
    const char *szOption;
} ChoiceOptionDef;

typedef struct {
    uint32_t dwID;
    uint32_t dwNameSpaceItem;
    uint32_t iStringID;
    int32_t iImage;
    uint8_t szDisplayName[MAX_DISPLAYNAME_SIZE];
} ResultItem;

typedef struct {
    uint32_t dwID;
    int32_t dwParent;
    uint32_t iStringID;
    int32_t cChildren;
    uint8_t szDisplayName[MAX_DISPLAYNAME_SIZE];
    int32_t cResultItems;
    uint32_t resultStartIndex;
    uint32_t guidId;
} NameSpaceItem;

/* --- Real GUIDs from rigpsnap.h --- */
static const RiGuid g_Guids[3] = {
    /* CLSID_GPTRemoteInstall: {3060E8CE-7020-11D2-842D-00C04FA372D4} */
    { 0x3060e8ceu, 0x7020u, 0x11d2u, { 0x84u, 0x2du, 0x00u, 0xc0u, 0x4fu, 0xa3u, 0x72u, 0xd4u } },
    /* NODEID_RemoteInstall: {3060E8CF-7020-11D2-842D-00C04FA372D4} */
    { 0x3060e8cfu, 0x7020u, 0x11d2u, { 0x84u, 0x2du, 0x00u, 0xc0u, 0x4fu, 0xa3u, 0x72u, 0xd4u } },
    /* CLSID_RIClientExtension: {3060E8D0-7020-11D2-842D-00C04FA372D4} */
    { 0x3060e8d0u, 0x7020u, 0x11d2u, { 0x84u, 0x2du, 0x00u, 0xc0u, 0x4fu, 0xa3u, 0x72u, 0xd4u } }
};

/* --- g_ChoiceOptions table from snapin.cpp + strings from rigpsnap.rc --- */
static const ChoiceOptionDef g_ChoiceOptions[CHOICE_OPT_COUNT] = {
    { IDC_R_AUTO_ALLOW,    IDC_R_AUTO_DONTCARE,    IDC_R_AUTO_DENY,    IDS_AUTO,    "OSAUTO"  },
    { IDC_R_CUST_ALLOW,    IDC_R_CUST_DONTCARE,    IDC_R_CUST_DENY,    IDS_CUSTOM,  "CUSTOM"  },
    { IDC_R_RESTART_ALLOW, IDC_R_RESTART_DONTCARE, IDC_R_RESTART_DENY, IDS_RESTART, "RESTART" },
    { IDC_R_TOOLS_ALLOW,   IDC_R_TOOLS_DONTCARE,   IDC_R_TOOLS_DENY,   IDS_TOOLS,   "TOOLS"   }
};

/* --- Static string literals from rigpsnap.rc, snapin.cpp, rigpsnap.cpp, compdata.cpp --- */
static const char g_StrSnapinName[] = "Remote Installation Services";
static const char g_StrChoiceOsc[] = "Choice Options";
static const char g_StrColumnName[] = "Name";
static const char g_StrOscRelPath[] = "\\Microsoft\\RemoteInstall\\oscfilter.ini";
static const char g_StrIniSection[] = "[Choice]\r\n";
static const char g_StrSnapinDll[] = "%SystemRoot%\\System32\\RIGPSNAP.dll";
static const char g_StrHelpChm[] = "%SystemRoot%\\Help\\ris.chm";
static const char g_StrHelpTopic[] = "RISconcepts.chm::/sag_RIS_CIW_Policy_and_ACLs.htm";
static const char g_StrClsidPrefix[] = "CLSID\\";
static const char g_StrInprocSuffix[] = "\\InProcServer32";
static const char g_StrMmcSnapIns[] = "Software\\Microsoft\\MMC\\SnapIns\\";
static const char g_StrNodeTypesSeg[] = "\\NodeTypes\\";
static const char g_StrMmcNodeTypes[] = "Software\\Microsoft\\MMC\\NodeTypes\\";
static const char g_StrExtNameSpace[] = "\\Extensions\\NameSpace";

/* --- Mutable snap-in and policy state (no heap) --- */
static uint8_t g_IoBuf[IO_BUF_SIZE];
static int32_t g_ChoiceValues[CHOICE_OPT_COUNT];
static uint32_t g_ChoiceDirty = 0u;
static uint32_t g_PolicyRevision = 0u;
static uint32_t g_NamespaceInitialized = 0u;
static uint32_t g_CompRefCount = 1u;
static int32_t g_ColumnSize = SNAPIN_DEFAULT_COLUMN_SIZE;
static int32_t g_ViewMode = SNAPIN_LVS_ICON;

static ResultItem g_UndefinedItems[1];
static ResultItem g_SamplesItems[1];
static NameSpaceItem g_NameSpace[NUM_NAMESPACE_ITEMS];

/* --- Freestanding byte helpers (no libc memcpy/memset) --- */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static uint32_t str_len_n(const char *s, uint32_t max_len) {
    uint32_t n = 0u;
    while (n < max_len && s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t append_bytes(uint8_t *dst, uint32_t pos, uint32_t cap,
                             const char *src, uint32_t src_len) {
    uint32_t i;
    if (cap == 0u) {
        return 0u;
    }
    for (i = 0u; i < src_len && pos + 1u < cap; i++) {
        dst[pos++] = (uint8_t)src[i];
    }
    dst[pos] = 0u;
    return pos;
}

static uint32_t append_cstr(uint8_t *dst, uint32_t pos, uint32_t cap, const char *s) {
    uint32_t n = str_len_n(s, cap);
    return append_bytes(dst, pos, cap, s, n);
}

static char to_upper_ascii(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (char)(c - 32u);
    }
    return (char)c;
}

static uint32_t hex_digit_upper(uint8_t v) {
    v &= 0x0fu;
    if (v < 10u) {
        return (uint32_t)('0' + v);
    }
    return (uint32_t)('A' + (v - 10u));
}

static uint32_t append_hex_byte(uint8_t *dst, uint32_t pos, uint32_t cap, uint8_t b) {
    if (pos + 2u >= cap) {
        if (cap > 0u) {
            dst[pos] = 0u;
        }
        return pos;
    }
    dst[pos++] = (uint8_t)hex_digit_upper((uint8_t)(b >> 4u));
    dst[pos++] = (uint8_t)hex_digit_upper(b);
    dst[pos] = 0u;
    return pos;
}

static uint32_t append_guid(uint8_t *dst, uint32_t pos, uint32_t cap, const RiGuid *g) {
    uint32_t i;
    pos = append_bytes(dst, pos, cap, "{", 1u);
    pos = append_hex_byte(dst, pos, cap, (uint8_t)((g->data1 >> 24u) & 0xffu));
    pos = append_hex_byte(dst, pos, cap, (uint8_t)((g->data1 >> 16u) & 0xffu));
    pos = append_hex_byte(dst, pos, cap, (uint8_t)((g->data1 >> 8u) & 0xffu));
    pos = append_hex_byte(dst, pos, cap, (uint8_t)(g->data1 & 0xffu));
    pos = append_bytes(dst, pos, cap, "-", 1u);
    pos = append_hex_byte(dst, pos, cap, (uint8_t)((g->data2 >> 8u) & 0xffu));
    pos = append_hex_byte(dst, pos, cap, (uint8_t)(g->data2 & 0xffu));
    pos = append_bytes(dst, pos, cap, "-", 1u);
    pos = append_hex_byte(dst, pos, cap, (uint8_t)((g->data3 >> 8u) & 0xffu));
    pos = append_hex_byte(dst, pos, cap, (uint8_t)(g->data3 & 0xffu));
    pos = append_bytes(dst, pos, cap, "-", 1u);
    pos = append_hex_byte(dst, pos, cap, g->data4[0]);
    pos = append_hex_byte(dst, pos, cap, g->data4[1]);
    pos = append_bytes(dst, pos, cap, "-", 1u);
    for (i = 2u; i < 8u; i++) {
        pos = append_hex_byte(dst, pos, cap, g->data4[i]);
    }
    pos = append_bytes(dst, pos, cap, "}", 1u);
    return pos;
}

static uint32_t ci_equals(const uint8_t *a, uint32_t a_len, const char *b) {
    uint32_t i = 0u;
    while (i < a_len && b[i] != '\0') {
        if (to_upper_ascii(a[i]) != to_upper_ascii((uint8_t)b[i])) {
            return 0u;
        }
        i++;
    }
    return (i == a_len && b[i] == '\0') ? 1u : 0u;
}

static int32_t parse_choice_decimal(const uint8_t *s, uint32_t len) {
    uint32_t i = 0u;
    int32_t sign = 1;
    int32_t val = 0;
    uint32_t saw_digit = 0u;

    while (i < len && (s[i] == ' ' || s[i] == '\t')) {
        i++;
    }
    if (i < len && (s[i] == '-' || s[i] == '+')) {
        if (s[i] == '-') {
            sign = -1;
        }
        i++;
    }
    while (i < len && s[i] >= '0' && s[i] <= '9') {
        saw_digit = 1u;
        val = (val * 10) + (int32_t)(s[i] - '0');
        i++;
    }
    if (!saw_digit) {
        return CHOICE_VAL_DONTCARE;
    }
    val *= sign;
    if (val == CHOICE_VAL_DENY || val == CHOICE_VAL_ALLOW) {
        return val;
    }
    return CHOICE_VAL_DONTCARE;
}

/* --- Exported shared buffer accessors --- */
WASM_EXPORT uint8_t *rigpsnap_io_buf(void) {
    return g_IoBuf;
}

WASM_EXPORT uint32_t rigpsnap_io_buf_size(void) {
    return IO_BUF_SIZE;
}

/* --- Namespace initialization matching layout.cpp InitNameSpace() --- */
WASM_EXPORT uint32_t rigpsnap_init_namespace(void) {
    zero_bytes((uint8_t *)g_UndefinedItems, (uint32_t)sizeof(g_UndefinedItems));
    zero_bytes((uint8_t *)g_SamplesItems, (uint32_t)sizeof(g_SamplesItems));
    zero_bytes((uint8_t *)g_NameSpace, (uint32_t)sizeof(g_NameSpace));

    /* g_Undefined[] from layout.cpp */
    g_UndefinedItems[0].dwID = 1u;
    g_UndefinedItems[0].dwNameSpaceItem = 1u;
    g_UndefinedItems[0].iStringID = 0u;
    g_UndefinedItems[0].iImage = 0;

    /* g_Samples[] from layout.cpp */
    g_SamplesItems[0].dwID = 2u;
    g_SamplesItems[0].dwNameSpaceItem = 1u;
    g_SamplesItems[0].iStringID = IDS_CHOICEOSC;
    g_SamplesItems[0].iImage = 0;
    append_cstr(g_SamplesItems[0].szDisplayName, 0u, MAX_DISPLAYNAME_SIZE, g_StrChoiceOsc);

    /* g_NameSpace[0]: Root */
    g_NameSpace[0].dwID = 0u;
    g_NameSpace[0].dwParent = -1;
    g_NameSpace[0].iStringID = 0u;
    g_NameSpace[0].cChildren = 0;
    g_NameSpace[0].cResultItems = 0;
    g_NameSpace[0].resultStartIndex = 0u;
    g_NameSpace[0].guidId = GUID_CLSID_GPT_REMOTE_INSTALL;

    /* g_NameSpace[1]: Remote Installation Services (IDS_SAMPLES / IDS_SNAPIN_NAME = 1) */
    g_NameSpace[1].dwID = 1u;
    g_NameSpace[1].dwParent = 0;
    g_NameSpace[1].iStringID = IDS_SAMPLES;
    g_NameSpace[1].cChildren = 0;
    append_cstr(g_NameSpace[1].szDisplayName, 0u, MAX_DISPLAYNAME_SIZE, g_StrSnapinName);
    g_NameSpace[1].cResultItems = 1;
    g_NameSpace[1].resultStartIndex = 0u;
    g_NameSpace[1].guidId = GUID_NODEID_REMOTE_INSTALL;

    g_NamespaceInitialized = 1u;
    return NUM_NAMESPACE_ITEMS;
}

WASM_EXPORT void rigpsnap_reset(void) {
    uint32_t i;
    zero_bytes(g_IoBuf, IO_BUF_SIZE);
    for (i = 0u; i < CHOICE_OPT_COUNT; i++) {
        g_ChoiceValues[i] = CHOICE_VAL_DONTCARE;
    }
    g_ChoiceDirty = 0u;
    g_PolicyRevision = 0u;
    g_CompRefCount = 1u;
    g_ColumnSize = SNAPIN_DEFAULT_COLUMN_SIZE;
    g_ViewMode = SNAPIN_LVS_ICON;
    rigpsnap_init_namespace();
}

/* --- Choice option policy state (snapin.cpp ChoiceDlgProc) --- */
WASM_EXPORT uint32_t rigpsnap_set_choice(uint32_t option_index, int32_t value) {
    int32_t norm;
    if (option_index >= CHOICE_OPT_COUNT) {
        return 0u;
    }
    if (value == CHOICE_VAL_DENY || value == CHOICE_VAL_ALLOW) {
        norm = value;
    } else {
        norm = CHOICE_VAL_DONTCARE;
    }
    if (g_ChoiceValues[option_index] != norm) {
        g_ChoiceValues[option_index] = norm;
        g_ChoiceDirty = 1u;
    }
    return 1u;
}

WASM_EXPORT int32_t rigpsnap_get_choice(uint32_t option_index) {
    if (option_index >= CHOICE_OPT_COUNT) {
        return CHOICE_VAL_DONTCARE;
    }
    return g_ChoiceValues[option_index];
}

/* Maps dialog radio button control IDs (resource.h) to option + policy value */
WASM_EXPORT uint32_t rigpsnap_set_choice_by_ctl_id(uint32_t ctl_id) {
    uint32_t i;
    if (ctl_id < IDC_FIRST_RADIO_BUTTON || ctl_id > IDC_LAST_RADIO_BUTTON) {
        return 0u;
    }
    for (i = 0u; i < CHOICE_OPT_COUNT; i++) {
        if (ctl_id == g_ChoiceOptions[i].dwCtlIdAllow) {
            return rigpsnap_set_choice(i, CHOICE_VAL_ALLOW);
        }
        if (ctl_id == g_ChoiceOptions[i].dwCtlIdDontCare) {
            return rigpsnap_set_choice(i, CHOICE_VAL_DONTCARE);
        }
        if (ctl_id == g_ChoiceOptions[i].dwCtlIdDeny) {
            return rigpsnap_set_choice(i, CHOICE_VAL_DENY);
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t rigpsnap_is_dirty(void) {
    return g_ChoiceDirty;
}

WASM_EXPORT uint32_t rigpsnap_get_policy_revision(void) {
    return g_PolicyRevision;
}

/* Mirrors PSN_APPLY / PSN_RESET state transition in ChoiceDlgProc */
WASM_EXPORT uint32_t rigpsnap_apply(void) {
    if (g_ChoiceDirty) {
        g_ChoiceDirty = 0u;
        g_PolicyRevision++;
        return 1u;
    }
    return 0u;
}

WASM_EXPORT void rigpsnap_reset_dirty(void) {
    g_ChoiceDirty = 0u;
}

/* Packs 4 choices into 8 bits: 2 bits per option (0=DontCare, 1=Allow, 2=Deny) */
WASM_EXPORT uint32_t rigpsnap_pack_choices(void) {
    uint32_t packed = 0u;
    uint32_t i;
    for (i = 0u; i < CHOICE_OPT_COUNT; i++) {
        uint32_t code = 0u;
        if (g_ChoiceValues[i] == CHOICE_VAL_ALLOW) {
            code = 1u;
        } else if (g_ChoiceValues[i] == CHOICE_VAL_DENY) {
            code = 2u;
        }
        packed |= (code << (i * 2u));
    }
    return packed;
}

WASM_EXPORT void rigpsnap_unpack_choices(uint32_t packed) {
    uint32_t i;
    for (i = 0u; i < CHOICE_OPT_COUNT; i++) {
        uint32_t code = (packed >> (i * 2u)) & 0x3u;
        int32_t val = CHOICE_VAL_DONTCARE;
        if (code == 1u) {
            val = CHOICE_VAL_ALLOW;
        } else if (code == 2u) {
            val = CHOICE_VAL_DENY;
        }
        g_ChoiceValues[i] = val;
    }
    g_ChoiceDirty = 1u;
}

/* --- OSC filter INI encoding/decoding (snapin.cpp oscfilter.ini) --- */
/* Writes [Choice] INI section to g_IoBuf; returns byte length (excluding NUL). */
WASM_EXPORT uint32_t rigpsnap_encode_osc_ini(void) {
    uint32_t pos = 0u;
    uint32_t i;
    pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_StrIniSection);
    for (i = 0u; i < CHOICE_OPT_COUNT; i++) {
        if (g_ChoiceValues[i] == CHOICE_VAL_DENY) {
            pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_ChoiceOptions[i].szOption);
            pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, "=0\r\n");
        } else if (g_ChoiceValues[i] == CHOICE_VAL_ALLOW) {
            pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_ChoiceOptions[i].szOption);
            pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, "=1\r\n");
        }
    }
    return pos;
}

/* Parses [Choice] INI section from g_IoBuf[0..len) into g_ChoiceValues.
 * Returns number of recognized option entries parsed in [Choice]. */
WASM_EXPORT uint32_t rigpsnap_decode_osc_ini(uint32_t len) {
    uint32_t i;
    uint32_t pos = 0u;
    uint32_t in_choice = 0u;
    uint32_t parsed = 0u;

    if (len > IO_BUF_SIZE) {
        len = IO_BUF_SIZE;
    }
    for (i = 0u; i < CHOICE_OPT_COUNT; i++) {
        g_ChoiceValues[i] = CHOICE_VAL_DONTCARE;
    }

    while (pos < len) {
        uint32_t line_start = pos;
        uint32_t line_end;
        uint32_t start;
        uint32_t end;

        while (pos < len && g_IoBuf[pos] != '\n' && g_IoBuf[pos] != '\r') {
            pos++;
        }
        line_end = pos;
        while (pos < len && (g_IoBuf[pos] == '\n' || g_IoBuf[pos] == '\r')) {
            pos++;
        }

        start = line_start;
        end = line_end;
        while (start < end && (g_IoBuf[start] == ' ' || g_IoBuf[start] == '\t')) {
            start++;
        }
        while (end > start && (g_IoBuf[end - 1u] == ' ' || g_IoBuf[end - 1u] == '\t')) {
            end--;
        }
        if (start >= end || g_IoBuf[start] == ';') {
            continue;
        }

        if (g_IoBuf[start] == '[') {
            if (g_IoBuf[end - 1u] == ']') {
                in_choice = ci_equals(&g_IoBuf[start + 1u], (end - start) - 2u, "Choice");
            }
            continue;
        }

        if (!in_choice) {
            continue;
        }

        {
            uint32_t eq = start;
            uint32_t key_end;
            uint32_t val_start;
            while (eq < end && g_IoBuf[eq] != '=') {
                eq++;
            }
            if (eq >= end) {
                continue;
            }
            key_end = eq;
            while (key_end > start && (g_IoBuf[key_end - 1u] == ' ' || g_IoBuf[key_end - 1u] == '\t')) {
                key_end--;
            }
            val_start = eq + 1u;
            for (i = 0u; i < CHOICE_OPT_COUNT; i++) {
                if (ci_equals(&g_IoBuf[start], key_end - start, g_ChoiceOptions[i].szOption)) {
                    g_ChoiceValues[i] = parse_choice_decimal(&g_IoBuf[val_start], end - val_start);
                    parsed++;
                    break;
                }
            }
        }
    }

    g_ChoiceDirty = 0u;
    return parsed;
}

/* --- Metadata and GUID formatting (rigpsnap.h, snapin.cpp, layout.cpp) --- */
WASM_EXPORT uint32_t rigpsnap_format_guid(uint32_t guid_id) {
    if (guid_id >= 3u) {
        g_IoBuf[0] = 0u;
        return 0u;
    }
    return append_guid(g_IoBuf, 0u, IO_BUF_SIZE, &g_Guids[guid_id]);
}

WASM_EXPORT uint32_t rigpsnap_get_choice_option_name(uint32_t option_index) {
    if (option_index >= CHOICE_OPT_COUNT) {
        g_IoBuf[0] = 0u;
        return 0u;
    }
    return append_cstr(g_IoBuf, 0u, IO_BUF_SIZE, g_ChoiceOptions[option_index].szOption);
}

WASM_EXPORT uint32_t rigpsnap_get_choice_option_ctl(uint32_t option_index, uint32_t which) {
    if (option_index >= CHOICE_OPT_COUNT) {
        return 0u;
    }
    switch (which) {
    case 0u: return g_ChoiceOptions[option_index].dwCtlIdAllow;
    case 1u: return g_ChoiceOptions[option_index].dwCtlIdDontCare;
    case 2u: return g_ChoiceOptions[option_index].dwCtlIdDeny;
    case 3u: return g_ChoiceOptions[option_index].dwValId;
    default: return 0u;
    }
}

/* --- Layout and CSnapIn/CComponentData state accessors --- */
WASM_EXPORT int32_t rigpsnap_get_namespace_field(uint32_t index, uint32_t field) {
    if (!g_NamespaceInitialized) {
        rigpsnap_init_namespace();
    }
    if (index >= NUM_NAMESPACE_ITEMS) {
        return -1;
    }
    switch (field) {
    case 0u: return (int32_t)g_NameSpace[index].dwID;
    case 1u: return g_NameSpace[index].dwParent;
    case 2u: return (int32_t)g_NameSpace[index].iStringID;
    case 3u: return g_NameSpace[index].cChildren;
    case 4u: return g_NameSpace[index].cResultItems;
    case 5u: return (int32_t)g_NameSpace[index].guidId;
    default: return -1;
    }
}

WASM_EXPORT uint32_t rigpsnap_get_namespace_display_name(uint32_t index) {
    if (!g_NamespaceInitialized) {
        rigpsnap_init_namespace();
    }
    if (index >= NUM_NAMESPACE_ITEMS) {
        g_IoBuf[0] = 0u;
        return 0u;
    }
    return append_cstr(g_IoBuf, 0u, IO_BUF_SIZE, (const char *)g_NameSpace[index].szDisplayName);
}

WASM_EXPORT uint32_t rigpsnap_get_result_item_display_name(uint32_t ns_index, uint32_t res_index) {
    const ResultItem *item;
    if (!g_NamespaceInitialized) {
        rigpsnap_init_namespace();
    }
    if (ns_index == 1u && res_index == 0u) {
        item = &g_SamplesItems[0];
    } else {
        g_IoBuf[0] = 0u;
        return 0u;
    }
    return append_cstr(g_IoBuf, 0u, IO_BUF_SIZE, (const char *)item->szDisplayName);
}

WASM_EXPORT uint32_t rigpsnap_get_column_name(void) {
    return append_cstr(g_IoBuf, 0u, IO_BUF_SIZE, g_StrColumnName);
}

WASM_EXPORT void rigpsnap_set_view_state(int32_t column_size, int32_t view_mode) {
    if (column_size > 0) {
        g_ColumnSize = column_size;
    }
    g_ViewMode = view_mode;
}

WASM_EXPORT int32_t rigpsnap_get_column_size(void) {
    return g_ColumnSize;
}

WASM_EXPORT int32_t rigpsnap_get_view_mode(void) {
    return g_ViewMode;
}

WASM_EXPORT int32_t rigpsnap_query_pages_for(uint32_t data_object_type) {
    /* snapin.cpp: QueryPagesFor returns S_OK iff type == CCT_RESULT */
    return (data_object_type == CCT_RESULT) ? S_OK_CODE : S_FALSE_CODE;
}

WASM_EXPORT uint32_t rigpsnap_get_property_page_id(uint32_t item_id) {
    /* snapin.cpp: CreatePropertyPages handles case 2 -> IDD_SCREEN */
    if (item_id == 2u) {
        return IDD_SCREEN;
    }
    return 0u;
}

WASM_EXPORT int32_t rigpsnap_compare_cookies(uint32_t cookie_a, uint32_t cookie_b) {
    return (cookie_a == cookie_b) ? S_OK_CODE : S_FALSE_CODE;
}

WASM_EXPORT uint32_t rigpsnap_addref(void) {
    g_CompRefCount++;
    return g_CompRefCount;
}

WASM_EXPORT uint32_t rigpsnap_release(void) {
    if (g_CompRefCount > 0u) {
        g_CompRefCount--;
    }
    return g_CompRefCount;
}

WASM_EXPORT int32_t rigpsnap_can_unload_now(void) {
    return (g_CompRefCount == 0u) ? S_OK_CODE : S_FALSE_CODE;
}

/* --- Path and registry key formatting (util.cpp, rigpsnap.cpp, compdata.cpp) --- */
/* Mirrors CheckSlash() in util.cpp: ensures trailing '\' in g_IoBuf[0..len). */
WASM_EXPORT uint32_t rigpsnap_check_slash(uint32_t len) {
    if (len >= IO_BUF_SIZE) {
        len = IO_BUF_SIZE - 1u;
    }
    if (len > 0u && g_IoBuf[len - 1u] != '\\') {
        if (len + 1u < IO_BUF_SIZE) {
            g_IoBuf[len++] = (uint8_t)'\\';
        }
    }
    g_IoBuf[len] = 0u;
    return len;
}

/* Appends "\Microsoft\RemoteInstall\oscfilter.ini" to GPO user path in g_IoBuf[0..len). */
WASM_EXPORT uint32_t rigpsnap_format_osc_path(uint32_t base_len) {
    if (base_len >= PATH_BUF_SIZE) {
        base_len = PATH_BUF_SIZE - 1u;
    }
    if (base_len > 0u && g_IoBuf[base_len - 1u] == '\\') {
        base_len--;
    }
    g_IoBuf[base_len] = 0u;
    return append_cstr(g_IoBuf, base_len, IO_BUF_SIZE, g_StrOscRelPath);
}

/* Mirrors parent-key truncation walk from RegCleanUpValue() in util.cpp.
 * Truncates g_IoBuf[0..len) at the last '\' and returns new length (0 if none). */
WASM_EXPORT uint32_t rigpsnap_parent_reg_key(uint32_t len) {
    uint32_t end;
    if (len > IO_BUF_SIZE - 1u) {
        len = IO_BUF_SIZE - 1u;
    }
    if (len == 0u) {
        g_IoBuf[0] = 0u;
        return 0u;
    }
    end = len - 1u;
    while (end > 0u && g_IoBuf[end] != '\\') {
        end--;
    }
    if (g_IoBuf[end] == '\\') {
        g_IoBuf[end] = 0u;
        return end;
    }
    g_IoBuf[0] = 0u;
    return 0u;
}

/* Formats NT 5.1 DllRegisterServer / GetHelpTopic key and topic strings into g_IoBuf.
 * For REGPATH_MMC_USER_EXT_NS, optional arg_len reads NODEID_User string from g_IoBuf[0..arg_len). */
WASM_EXPORT uint32_t rigpsnap_format_reg_path(uint32_t kind, uint32_t arg_len) {
    uint8_t arg_copy[64];
    uint32_t copy_len = 0u;
    uint32_t pos = 0u;
    uint32_t i;

    if (kind == REGPATH_MMC_USER_EXT_NS && arg_len > 0u) {
        copy_len = (arg_len < 63u) ? arg_len : 63u;
        for (i = 0u; i < copy_len; i++) {
            arg_copy[i] = g_IoBuf[i];
        }
        arg_copy[copy_len] = 0u;
    }

    g_IoBuf[0] = 0u;
    switch (kind) {
    case REGPATH_CLSID:
        pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_StrClsidPrefix);
        pos = append_guid(g_IoBuf, pos, IO_BUF_SIZE, &g_Guids[GUID_CLSID_GPT_REMOTE_INSTALL]);
        return pos;
    case REGPATH_INPROC:
        pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_StrClsidPrefix);
        pos = append_guid(g_IoBuf, pos, IO_BUF_SIZE, &g_Guids[GUID_CLSID_GPT_REMOTE_INSTALL]);
        pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_StrInprocSuffix);
        return pos;
    case REGPATH_MMC_SNAPIN:
        pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_StrMmcSnapIns);
        pos = append_guid(g_IoBuf, pos, IO_BUF_SIZE, &g_Guids[GUID_CLSID_GPT_REMOTE_INSTALL]);
        return pos;
    case REGPATH_MMC_SNAPIN_NODETYPE:
        pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_StrMmcSnapIns);
        pos = append_guid(g_IoBuf, pos, IO_BUF_SIZE, &g_Guids[GUID_CLSID_GPT_REMOTE_INSTALL]);
        pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_StrNodeTypesSeg);
        pos = append_guid(g_IoBuf, pos, IO_BUF_SIZE, &g_Guids[GUID_NODEID_REMOTE_INSTALL]);
        return pos;
    case REGPATH_MMC_NODETYPE:
        pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_StrMmcNodeTypes);
        pos = append_guid(g_IoBuf, pos, IO_BUF_SIZE, &g_Guids[GUID_NODEID_REMOTE_INSTALL]);
        return pos;
    case REGPATH_MMC_USER_EXT_NS:
        pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_StrMmcNodeTypes);
        if (copy_len > 0u) {
            pos = append_bytes(g_IoBuf, pos, IO_BUF_SIZE, (const char *)arg_copy, copy_len);
        } else {
            pos = append_guid(g_IoBuf, pos, IO_BUF_SIZE, &g_Guids[GUID_NODEID_REMOTE_INSTALL]);
        }
        pos = append_cstr(g_IoBuf, pos, IO_BUF_SIZE, g_StrExtNameSpace);
        return pos;
    case REGPATH_SNAPIN_DLL:
        return append_cstr(g_IoBuf, 0u, IO_BUF_SIZE, g_StrSnapinDll);
    case REGPATH_HELP_CHM:
        return append_cstr(g_IoBuf, 0u, IO_BUF_SIZE, g_StrHelpChm);
    case REGPATH_HELP_TOPIC:
        return append_cstr(g_IoBuf, 0u, IO_BUF_SIZE, g_StrHelpTopic);
    default:
        return 0u;
    }
}
