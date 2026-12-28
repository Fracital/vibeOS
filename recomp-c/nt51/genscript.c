/*
 * Standalone freestanding C -> WASM port of NT 5.1 Cluster Generic Script
 * Resource DLL (genscript.dll).
 *
 * Source references (NT 5.1 XPSP1):
 *   base/cluster/resdll/genscript/genscript.h
 *   base/cluster/resdll/genscript/genscript.cpp
 *   base/cluster/resdll/genscript/scriptresource.h
 *   base/cluster/resdll/genscript/scriptresource.cpp
 *   base/cluster/resdll/genscript/resourceobject.h
 *   base/cluster/resdll/genscript/resourceobject.cpp
 *   base/cluster/resdll/genscript/activescriptsite.h
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;
typedef int int32_t;
typedef unsigned long uintptr_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* Resource type name from genscript.h: SCRIPTRES_RESTYPE_NAME = L"ScriptRes" */
#define SCRIPTRES_RESTYPE_LEN               9u

/* Private property item format from genscript.cpp: GenScriptResourcePrivateProperties */
#define PARAM_NAME_PATH_LEN                 4u /* "Path" */
#define CLUSREG_NAME_SCRIPT_FILEPATH_LEN    14u /* "ScriptFilepath" */
#define CLUSPROP_FORMAT_SZ                  3u
#define RESUTIL_PROPITEM_REQUIRED           0x00000002u

/* CLRES_VERSION_V1_00 from resapi.h / genscript.cpp */
#define CLRES_VERSION_V1_00                 0x00010000u

/* Cluster control codes from clusapi.h / genscript.cpp */
#define CLUSCTL_RESOURCE_UNKNOWN                                0x01000000u
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS              0x0100006Du
#define CLUSCTL_RESOURCE_TYPE_UNKNOWN                           0x02000000u
#define CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS 0x0200006Du

/* Win32 error codes used across genscript.cpp, scriptresource.cpp, resourceobject.cpp */
#define ERROR_SUCCESS                       0u
#define ERROR_INVALID_FUNCTION              1u
#define ERROR_FILE_NOT_FOUND                2u
#define ERROR_NOT_ENOUGH_MEMORY             8u
#define ERROR_OUTOFMEMORY                   14u
#define ERROR_INVALID_PARAMETER             87u
#define ERROR_MORE_DATA                     234u
#define ERROR_NO_MORE_ITEMS                 259u
#define ERROR_IO_PENDING                    997u
#define ERROR_RETRY                         1237u
#define ERROR_INVALID_DATATYPE              1804u

/* HRESULT values used in genscript sources */
#define S_OK                                0x00000000u
#define S_FALSE                             0x00000001u
#define E_NOTIMPL                           0x80004001u
#define E_NOINTERFACE                       0x80004002u
#define E_POINTER                           0x80004003u
#define E_FAIL                              0x80004005u
#define E_INVALIDARG                        0x80070057u
#define E_OUTOFMEMORY                       0x8007000Eu
#define DISP_E_UNKNOWNNAME                  0x80020006u
#define DISP_E_MEMBERNOTFOUND               0x80020003u
#define DISP_E_EXCEPTION                    0x80020009u
#define DISP_E_BADPARAMCOUNT                0x8002000Eu
#define DISP_E_TYPEMISMATCH                 0x80020005u
#define FACILITY_WIN32                      7u

/* Helper macro matching Windows HRESULT_FROM_WIN32(x) */
#define HR_FROM_WIN32(x) \
    ((uint32_t)(x) == 0u ? 0u : (0x80000000u | (FACILITY_WIN32 << 16) | ((uint32_t)(x) & 0xFFFFu)))

/* EMESSAGE enum from scriptresource.h */
#define MSG_UNKNOWN                         0u
#define MSG_OPEN                            1u
#define MSG_CLOSE                           2u
#define MSG_ONLINE                          3u
#define MSG_OFFLINE                         4u
#define MSG_TERMINATE                       5u
#define MSG_LOOKSALIVE                      6u
#define MSG_ISALIVE                         7u
#define MSG_DIE                             8u
#define MSG_MAX                             9u

/* DISPID_UNKNOWN from oaidl.h / scriptresource.cpp */
#define DISPID_UNKNOWN                      0xFFFFFFFFu

/* Active Script engine SCRIPTSTATE enum from activscp.h / scriptresource.cpp */
#define SCRIPTSTATE_UNINITIALIZED           0u
#define SCRIPTSTATE_STARTED                 1u
#define SCRIPTSTATE_CONNECTED               2u
#define SCRIPTSTATE_DISCONNECTED            3u
#define SCRIPTSTATE_CLOSED                  4u
#define SCRIPTSTATE_INITIALIZED             5u

/* Active Script flags from scriptresource.cpp / activescriptsite.h */
#define SCRIPTITEM_ISVISIBLE                0x00000002u

/* Cluster resource state enum (CLUSRES_RESOURCE_STATE) */
#define CLUSRES_STATE_UNKNOWN               0xFFFFFFFFu
#define CLUSRES_STATE_INHERITED             0u
#define CLUSRES_STATE_INITIALIZING          1u
#define CLUSRES_STATE_ONLINE                2u
#define CLUSRES_STATE_OFFLINE               3u
#define CLUSRES_STATE_FAILED                4u
#define CLUSRES_STATE_PENDING               128u
#define CLUSRES_STATE_ONLINE_PENDING        129u
#define CLUSRES_STATE_OFFLINE_PENDING       130u

/* Entry-point dispatch table indices matching CLRES_V1_FUNCTION_TABLE in genscript.cpp */
#define EP_OPEN                             0u
#define EP_CLOSE                            1u
#define EP_ONLINE                           2u
#define EP_OFFLINE                          3u
#define EP_TERMINATE                        4u
#define EP_LOOKSALIVE                       5u
#define EP_ISALIVE                          6u
#define EP_ARBITRATE                        7u
#define EP_RELEASE                          8u
#define EP_RESOURCE_CONTROL                 9u
#define EP_TYPE_CONTROL                     10u
#define EP_COUNT                            11u

/* Script engine association IDs from MakeScriptEngineAssociation (scriptresource.cpp) */
#define ENGINE_NONE                         0u
#define ENGINE_VBSCRIPT                     1u /* .vbs and special-cased .scr */
#define ENGINE_JSCRIPT                      2u /* .js */

/* Registry value types used in CResourceObject (resourceobject.cpp) */
#define REG_NONE                            0u
#define REG_SZ                              1u
#define REG_EXPAND_SZ                       2u
#define REG_BINARY                          3u
#define REG_DWORD                           4u
#define REG_MULTI_SZ                        7u

/* VARIANT VARTYPE subset used in CResourceObject::AddPrivateProperty / Read / Write */
#define VT_EMPTY                            0u
#define VT_I2                               2u
#define VT_I4                               3u
#define VT_BSTR                             8u
#define VT_BOOL                             11u
#define VT_UI1                              17u
#define VT_UI2                              18u
#define VT_UI4                              19u
#define VT_INT                              22u
#define VT_UINT                             23u
#define VT_SAFEARRAY                        27u

/* DISPATCH flags from resourceobject.cpp */
#define DISPATCH_METHOD                     0x1u
#define DISPATCH_PROPERTYGET                0x2u
#define DISPATCH_PROPERTYPUT                0x4u

/* STATIC_AUTOMATION_METHODS from resourceobject.cpp line 19 */
#define STATIC_AUTOMATION_METHODS           4u
#define DISPID_NAME                         0u
#define DISPID_LOG_INFORMATION              1u
#define DISPID_ADD_PROPERTY                 2u
#define DISPID_REMOVE_PROPERTY              3u

/* Implemented script method bitmask for simulated script dispatch validation */
#define METHOD_BIT_OPEN                     0x01u
#define METHOD_BIT_CLOSE                    0x02u
#define METHOD_BIT_ONLINE                   0x04u
#define METHOD_BIT_OFFLINE                  0x08u
#define METHOD_BIT_TERMINATE                0x10u
#define METHOD_BIT_LOOKSALIVE               0x20u
#define METHOD_BIT_ISALIVE                  0x40u

/* Static buffer limits */
#define MAX_RESOURCES                       8u
#define MAX_NAME_LEN                        64u
#define MAX_PATH_LEN                        256u
#define MAX_PROPS                           16u
#define MAX_PROP_NAME_LEN                   48u
#define MAX_PROP_VAL_LEN                    128u
#define MAX_LOG_LEN                         128u
#define IO_BUF_SIZE                         512u

/* Static structures */
typedef struct {
    uint8_t used;
    uint8_t type; /* REG_SZ, REG_EXPAND_SZ, REG_BINARY, REG_DWORD, REG_MULTI_SZ */
    uint32_t name_len;
    uint32_t val_len;
    uint32_t dword_val;
    uint8_t name[MAX_PROP_NAME_LEN];
    uint8_t val[MAX_PROP_VAL_LEN];
} ScriptProp;

typedef struct {
    uint8_t in_use;
    uint8_t ref_count;
    uint8_t engine_id;
    uint8_t script_state;
    uint8_t last_looks_alive;
    uint8_t last_is_alive;
    uint8_t implemented_mask;
    uint8_t is_connected;
    uint32_t resource_state;
    uint32_t last_msg;
    uint32_t last_hr;
    uint32_t last_win32_err;
    uint32_t open_count;
    uint32_t online_count;
    uint32_t offline_count;
    uint32_t close_count;
    uint32_t terminate_count;
    uint32_t looks_alive_count;
    uint32_t is_alive_count;
    uint32_t dispid_open;
    uint32_t dispid_close;
    uint32_t dispid_online;
    uint32_t dispid_offline;
    uint32_t dispid_terminate;
    uint32_t dispid_looks_alive;
    uint32_t dispid_is_alive;
    uint32_t name_len;
    uint32_t path_len;
    uint32_t log_len;
    uint8_t name[MAX_NAME_LEN];
    uint8_t script_path[MAX_PATH_LEN];
    uint8_t last_log[MAX_LOG_LEN];
    ScriptProp props[MAX_PROPS];
} ScriptResource;

/* DLL globals matching genscript.cpp */
static uint32_t g_c_objects = 0u;
static uint32_t g_c_lock = 0u;
static uint32_t g_last_err = ERROR_SUCCESS;
static uint8_t g_io_in[IO_BUF_SIZE];
static uint8_t g_io_out[IO_BUF_SIZE];
static ScriptResource g_res[MAX_RESOURCES];

/* Static byte helpers (no libc, no memcpy/memset emission) */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t eq_icase(const uint8_t *a, uint32_t alen, const uint8_t *b, uint32_t blen) {
    uint32_t i;
    if (alen != blen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t str_len_const(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t eq_icase_cstr(const uint8_t *a, uint32_t alen, const char *s) {
    uint32_t slen = str_len_const(s);
    uint32_t i;
    if (alen != slen) {
        return 0u;
    }
    for (i = 0u; i < alen; i++) {
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)s[i])) {
            return 0u;
        }
    }
    return 1u;
}

static void write_u32_le(uint8_t *dst, uint32_t v) {
    dst[0] = (uint8_t)(v & 0xFFu);
    dst[1] = (uint8_t)((v >> 8) & 0xFFu);
    dst[2] = (uint8_t)((v >> 16) & 0xFFu);
    dst[3] = (uint8_t)((v >> 24) & 0xFFu);
}

static uint32_t read_u32_le(const uint8_t *src) {
    return (uint32_t)src[0]
        | ((uint32_t)src[1] << 8)
        | ((uint32_t)src[2] << 16)
        | ((uint32_t)src[3] << 24);
}

static void reset_resource(ScriptResource *r) {
    uint32_t i;
    r->in_use = 0u;
    r->ref_count = 0u;
    r->engine_id = ENGINE_NONE;
    r->script_state = SCRIPTSTATE_UNINITIALIZED;
    r->last_looks_alive = 0u;
    r->last_is_alive = 0u;
    r->implemented_mask = 0x7Fu;
    r->is_connected = 0u;
    r->resource_state = CLUSRES_STATE_OFFLINE;
    r->last_msg = MSG_UNKNOWN;
    r->last_hr = S_OK;
    r->last_win32_err = ERROR_SUCCESS;
    r->open_count = 0u;
    r->online_count = 0u;
    r->offline_count = 0u;
    r->close_count = 0u;
    r->terminate_count = 0u;
    r->looks_alive_count = 0u;
    r->is_alive_count = 0u;
    r->dispid_open = DISPID_UNKNOWN;
    r->dispid_close = DISPID_UNKNOWN;
    r->dispid_online = DISPID_UNKNOWN;
    r->dispid_offline = DISPID_UNKNOWN;
    r->dispid_terminate = DISPID_UNKNOWN;
    r->dispid_looks_alive = DISPID_UNKNOWN;
    r->dispid_is_alive = DISPID_UNKNOWN;
    r->name_len = 0u;
    r->path_len = 0u;
    r->log_len = 0u;
    zero_bytes(r->name, MAX_NAME_LEN);
    zero_bytes(r->script_path, MAX_PATH_LEN);
    zero_bytes(r->last_log, MAX_LOG_LEN);
    for (i = 0u; i < MAX_PROPS; i++) {
        r->props[i].used = 0u;
        r->props[i].type = REG_NONE;
        r->props[i].name_len = 0u;
        r->props[i].val_len = 0u;
        r->props[i].dword_val = 0u;
        zero_bytes(r->props[i].name, MAX_PROP_NAME_LEN);
        zero_bytes(r->props[i].val, MAX_PROP_VAL_LEN);
    }
}

static uint32_t valid_handle(uint32_t handle) {
    if (handle == 0u || handle > MAX_RESOURCES) {
        return 0u;
    }
    return g_res[handle - 1u].in_use;
}

static ScriptResource *get_res(uint32_t handle) {
    if (!valid_handle(handle)) {
        return (ScriptResource *)0;
    }
    return &g_res[handle - 1u];
}

static void set_log(ScriptResource *r, const char *msg) {
    uint32_t n = str_len_const(msg);
    if (n >= MAX_LOG_LEN) {
        n = MAX_LOG_LEN - 1u;
    }
    copy_bytes(r->last_log, (const uint8_t *)msg, n);
    r->last_log[n] = 0u;
    r->log_len = n;
}

/*
 * Check extension and map to Active Script engine association.
 * Mirrors CScriptResource::MakeScriptEngineAssociation in scriptresource.cpp:
 *   - Empty path or missing extension -> ERROR_FILE_NOT_FOUND
 *   - .scr -> VBScript (special-case pre-parse in scriptresource.cpp line 1647)
 *   - .vbs -> VBScript
 *   - .js  -> JScript
 *   - anything else -> ERROR_FILE_NOT_FOUND
 */
static uint32_t detect_engine_from_path(const uint8_t *path, uint32_t len) {
    uint32_t i;
    uint32_t dot = 0xFFFFFFFFu;
    uint32_t slash = 0u;
    uint32_t ext_len;
    const uint8_t *ext;

    if (len == 0u || len >= MAX_PATH_LEN) {
        return ENGINE_NONE;
    }
    /* Reject control characters or trailing whitespace/dot-only basename */
    for (i = 0u; i < len; i++) {
        uint8_t c = path[i];
        if (c == 0u || c < 0x20u || c == (uint8_t)'*' || c == (uint8_t)'?' || c == (uint8_t)'"' || c == (uint8_t)'<' || c == (uint8_t)'>' || c == (uint8_t)'|') {
            return ENGINE_NONE;
        }
        if (c == (uint8_t)'\\' || c == (uint8_t)'/') {
            slash = i + 1u;
            dot = 0xFFFFFFFFu;
        } else if (c == (uint8_t)'.') {
            dot = i;
        }
    }
    if (dot == 0xFFFFFFFFu || dot == slash || dot + 1u >= len) {
        return ENGINE_NONE;
    }
    ext = &path[dot];
    ext_len = len - dot;

    if (eq_icase_cstr(ext, ext_len, ".vbs")) {
        return ENGINE_VBSCRIPT;
    }
    if (eq_icase_cstr(ext, ext_len, ".scr")) {
        return ENGINE_VBSCRIPT;
    }
    if (eq_icase_cstr(ext, ext_len, ".js")) {
        return ENGINE_JSCRIPT;
    }
    return ENGINE_NONE;
}

static uint32_t do_connect(ScriptResource *r) {
    uint32_t engine;
    if (r->path_len == 0u) {
        r->last_win32_err = ERROR_FILE_NOT_FOUND;
        r->last_hr = HR_FROM_WIN32(ERROR_FILE_NOT_FOUND);
        set_log(r, "DoConnect: ScriptFilepath missing");
        return r->last_hr;
    }
    engine = detect_engine_from_path(r->script_path, r->path_len);
    if (engine == ENGINE_NONE) {
        r->last_win32_err = ERROR_FILE_NOT_FOUND;
        r->last_hr = HR_FROM_WIN32(ERROR_FILE_NOT_FOUND);
        set_log(r, "DoConnect: Error getting engine");
        return r->last_hr;
    }
    /* CScriptResource::DoConnect sequence: InitNew -> SetScriptSite -> AddNamedItem("Resource") -> SetScriptState(CONNECTED) */
    r->engine_id = (uint8_t)engine;
    r->script_state = SCRIPTSTATE_INITIALIZED;
    r->script_state = SCRIPTSTATE_CONNECTED;
    r->is_connected = 1u;

    /* Populate DISPIDs matching OnOnline in scriptresource.cpp */
    r->dispid_online = (r->implemented_mask & METHOD_BIT_ONLINE) ? 10u : DISPID_UNKNOWN;
    r->dispid_close = (r->implemented_mask & METHOD_BIT_CLOSE) ? 11u : DISPID_UNKNOWN;
    r->dispid_offline = (r->implemented_mask & METHOD_BIT_OFFLINE) ? 12u : DISPID_UNKNOWN;
    r->dispid_terminate = (r->implemented_mask & METHOD_BIT_TERMINATE) ? 13u : DISPID_UNKNOWN;
    r->dispid_looks_alive = (r->implemented_mask & METHOD_BIT_LOOKSALIVE) ? 14u : DISPID_UNKNOWN;
    r->dispid_is_alive = (r->implemented_mask & METHOD_BIT_ISALIVE) ? 15u : DISPID_UNKNOWN;

    r->last_win32_err = ERROR_SUCCESS;
    r->last_hr = S_OK;
    return S_OK;
}

static void do_disconnect(ScriptResource *r) {
    /* CScriptResource::DoDisconnect tears down engine and releases interfaces */
    r->is_connected = 0u;
    r->engine_id = ENGINE_NONE;
    r->script_state = SCRIPTSTATE_CLOSED;
    r->dispid_open = DISPID_UNKNOWN;
    r->dispid_close = DISPID_UNKNOWN;
    r->dispid_online = DISPID_UNKNOWN;
    r->dispid_offline = DISPID_UNKNOWN;
    r->dispid_terminate = DISPID_UNKNOWN;
    r->dispid_looks_alive = DISPID_UNKNOWN;
    r->dispid_is_alive = DISPID_UNKNOWN;
}

static int32_t find_prop_index(const ScriptResource *r, const uint8_t *name, uint32_t name_len) {
    uint32_t i;
    for (i = 0u; i < MAX_PROPS; i++) {
        if (r->props[i].used && eq_icase(r->props[i].name, r->props[i].name_len, name, name_len)) {
            return (int32_t)i;
        }
    }
    return -1;
}

/* Public I/O buffer exports */
WASM_EXPORT uint32_t genscript_get_in_buf(void) {
    return (uint32_t)(uintptr_t)&g_io_in[0];
}

WASM_EXPORT uint32_t genscript_get_out_buf(void) {
    return (uint32_t)(uintptr_t)&g_io_out[0];
}

WASM_EXPORT uint32_t genscript_get_io_size(void) {
    return IO_BUF_SIZE;
}

WASM_EXPORT void genscript_reset_all(void) {
    uint32_t i;
    g_c_objects = 0u;
    g_c_lock = 0u;
    g_last_err = ERROR_SUCCESS;
    zero_bytes(g_io_in, IO_BUF_SIZE);
    zero_bytes(g_io_out, IO_BUF_SIZE);
    for (i = 0u; i < MAX_RESOURCES; i++) {
        reset_resource(&g_res[i]);
    }
}

/* Error and pending code mapping */
WASM_EXPORT uint32_t genscript_hresult_from_win32(uint32_t win32_err) {
    return HR_FROM_WIN32(win32_err);
}

WASM_EXPORT uint32_t genscript_win32_from_hresult(uint32_t hr) {
    if (hr == S_OK) {
        return ERROR_SUCCESS;
    }
    if ((hr & 0xFFFF0000u) == (0x80000000u | (FACILITY_WIN32 << 16))) {
        return hr & 0xFFFFu;
    }
    return hr;
}

WASM_EXPORT uint32_t genscript_is_pending_status(uint32_t status) {
    if (status == ERROR_IO_PENDING || status == HR_FROM_WIN32(ERROR_IO_PENDING)) {
        return 1u;
    }
    if (status == CLUSRES_STATE_PENDING
        || status == CLUSRES_STATE_ONLINE_PENDING
        || status == CLUSRES_STATE_OFFLINE_PENDING) {
        return 1u;
    }
    return 0u;
}

WASM_EXPORT uint32_t genscript_map_state_to_win32(uint32_t res_state) {
    switch (res_state) {
    case CLUSRES_STATE_ONLINE:
    case CLUSRES_STATE_OFFLINE:
        return ERROR_SUCCESS;
    case CLUSRES_STATE_INITIALIZING:
        return ERROR_RETRY;
    case CLUSRES_STATE_PENDING:
    case CLUSRES_STATE_ONLINE_PENDING:
    case CLUSRES_STATE_OFFLINE_PENDING:
        return ERROR_IO_PENDING;
    case CLUSRES_STATE_FAILED:
        return E_FAIL;
    default:
        return ERROR_INVALID_PARAMETER;
    }
}

WASM_EXPORT uint32_t genscript_get_last_error(void) {
    return g_last_err;
}

WASM_EXPORT uint32_t genscript_get_object_count(void) {
    return g_c_objects;
}

/* Entry-point dispatch table metadata matching CLRES_V1_FUNCTION_TABLE (genscript.cpp) */
WASM_EXPORT uint32_t genscript_get_table_version(void) {
    return CLRES_VERSION_V1_00;
}

WASM_EXPORT uint32_t genscript_get_entrypoint_count(void) {
    return EP_COUNT;
}

WASM_EXPORT uint32_t genscript_get_entrypoint_present(uint32_t index) {
    switch (index) {
    case EP_OPEN:
    case EP_CLOSE:
    case EP_ONLINE:
    case EP_OFFLINE:
    case EP_TERMINATE:
    case EP_LOOKSALIVE:
    case EP_ISALIVE:
    case EP_RESOURCE_CONTROL:
    case EP_TYPE_CONTROL:
        return 1u;
    case EP_ARBITRATE:
    case EP_RELEASE:
    default:
        /* genscript.cpp passes NULL for Arbitrate and Release */
        return 0u;
    }
}

WASM_EXPORT uint32_t genscript_get_entrypoint_name(uint32_t index) {
    const char *name = "";
    uint32_t len;
    switch (index) {
    case EP_OPEN:             name = "ScriptResOpen"; break;
    case EP_CLOSE:            name = "ScriptResClose"; break;
    case EP_ONLINE:           name = "ScriptResOnline"; break;
    case EP_OFFLINE:          name = "ScriptResOffline"; break;
    case EP_TERMINATE:        name = "ScriptResTerminate"; break;
    case EP_LOOKSALIVE:       name = "ScriptResLooksAlive"; break;
    case EP_ISALIVE:          name = "ScriptResIsAlive"; break;
    case EP_ARBITRATE:        name = "NULL"; break;
    case EP_RELEASE:          name = "NULL"; break;
    case EP_RESOURCE_CONTROL: name = "ScriptResResourceControl"; break;
    case EP_TYPE_CONTROL:     name = "ScriptResTypeControl"; break;
    default:                  return 0u;
    }
    len = str_len_const(name);
    copy_bytes(g_io_out, (const uint8_t *)name, len);
    g_io_out[len] = 0u;
    return len;
}

/* ScriptFilepath validation and engine association (MakeScriptEngineAssociation) */
WASM_EXPORT uint32_t genscript_validate_script_path(uint32_t len) {
    uint32_t engine;
    if (len > IO_BUF_SIZE) {
        g_last_err = ERROR_INVALID_PARAMETER;
        return ENGINE_NONE;
    }
    engine = detect_engine_from_path(g_io_in, len);
    if (engine == ENGINE_NONE) {
        g_last_err = ERROR_FILE_NOT_FOUND;
    } else {
        g_last_err = ERROR_SUCCESS;
    }
    return engine;
}

WASM_EXPORT uint32_t genscript_get_engine_name(uint32_t engine_id) {
    const char *name;
    uint32_t len;
    if (engine_id == ENGINE_VBSCRIPT) {
        name = "VBScript";
    } else if (engine_id == ENGINE_JSCRIPT) {
        name = "JScript";
    } else {
        return 0u;
    }
    len = str_len_const(name);
    copy_bytes(g_io_out, (const uint8_t *)name, len);
    g_io_out[len] = 0u;
    return len;
}

/* Cluster resource entry points matching genscript.cpp */
WASM_EXPORT uint32_t genscript_open(uint32_t name_len) {
    uint32_t i;
    ScriptResource *r = (ScriptResource *)0;
    uint32_t handle = 0u;

    if (name_len == 0u || name_len >= MAX_NAME_LEN || name_len > IO_BUF_SIZE) {
        g_last_err = ERROR_INVALID_PARAMETER;
        return 0u;
    }
    for (i = 0u; i < MAX_RESOURCES; i++) {
        if (!g_res[i].in_use) {
            r = &g_res[i];
            handle = i + 1u;
            break;
        }
    }
    if (r == (ScriptResource *)0) {
        g_last_err = ERROR_OUTOFMEMORY;
        return 0u;
    }
    reset_resource(r);
    r->in_use = 1u;
    r->ref_count = 1u;
    r->name_len = name_len;
    copy_bytes(r->name, g_io_in, name_len);
    r->name[name_len] = 0u;
    r->open_count = 1u;
    r->last_msg = MSG_OPEN;
    /* NT 5.1 CScriptResource::OnOpen returns HRESULT_FROM_WIN32(ERROR_RETRY) */
    r->last_win32_err = ERROR_RETRY;
    r->last_hr = HR_FROM_WIN32(ERROR_RETRY);
    r->resource_state = CLUSRES_STATE_INITIALIZING;
    set_log(r, "Leave OnOpen without calling connect.");
    g_c_objects++;
    g_last_err = ERROR_RETRY;
    return handle;
}

WASM_EXPORT uint32_t genscript_set_script_filepath(uint32_t handle, uint32_t path_len) {
    ScriptResource *r = get_res(handle);
    uint32_t engine;
    if (r == (ScriptResource *)0) {
        g_last_err = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    if (path_len == 0u || path_len >= MAX_PATH_LEN || path_len > IO_BUF_SIZE) {
        g_last_err = ERROR_INVALID_PARAMETER;
        return E_INVALIDARG;
    }
    engine = detect_engine_from_path(g_io_in, path_len);
    if (engine == ENGINE_NONE) {
        r->last_win32_err = ERROR_FILE_NOT_FOUND;
        r->last_hr = HR_FROM_WIN32(ERROR_FILE_NOT_FOUND);
        g_last_err = ERROR_FILE_NOT_FOUND;
        return r->last_hr;
    }
    copy_bytes(r->script_path, g_io_in, path_len);
    r->script_path[path_len] = 0u;
    r->path_len = path_len;
    r->engine_id = (uint8_t)engine;
    r->last_win32_err = ERROR_SUCCESS;
    r->last_hr = S_OK;
    g_last_err = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT uint32_t genscript_set_implemented_methods(uint32_t handle, uint32_t mask) {
    ScriptResource *r = get_res(handle);
    if (r == (ScriptResource *)0) {
        return E_INVALIDARG;
    }
    r->implemented_mask = (uint8_t)(mask & 0x7Fu);
    if (r->is_connected) {
        r->dispid_online = (r->implemented_mask & METHOD_BIT_ONLINE) ? 10u : DISPID_UNKNOWN;
        r->dispid_close = (r->implemented_mask & METHOD_BIT_CLOSE) ? 11u : DISPID_UNKNOWN;
        r->dispid_offline = (r->implemented_mask & METHOD_BIT_OFFLINE) ? 12u : DISPID_UNKNOWN;
        r->dispid_terminate = (r->implemented_mask & METHOD_BIT_TERMINATE) ? 13u : DISPID_UNKNOWN;
        r->dispid_looks_alive = (r->implemented_mask & METHOD_BIT_LOOKSALIVE) ? 14u : DISPID_UNKNOWN;
        r->dispid_is_alive = (r->implemented_mask & METHOD_BIT_ISALIVE) ? 15u : DISPID_UNKNOWN;
    }
    return S_OK;
}

WASM_EXPORT uint32_t genscript_online(uint32_t handle) {
    ScriptResource *r = get_res(handle);
    uint32_t hr;
    if (r == (ScriptResource *)0) {
        return E_INVALIDARG;
    }
    r->last_msg = MSG_ONLINE;
    r->online_count++;
    r->resource_state = CLUSRES_STATE_ONLINE_PENDING;

    hr = do_connect(r);
    if (hr != S_OK) {
        r->resource_state = CLUSRES_STATE_FAILED;
        g_last_err = r->last_win32_err;
        return hr;
    }
    /* OnOnline assumes LooksAlive = TRUE (scriptresource.cpp line 1143) */
    r->last_looks_alive = 1u;
    r->last_is_alive = 1u;
    r->resource_state = CLUSRES_STATE_ONLINE;
    r->last_hr = S_OK;
    r->last_win32_err = ERROR_SUCCESS;
    g_last_err = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT uint32_t genscript_offline(uint32_t handle) {
    ScriptResource *r = get_res(handle);
    if (r == (ScriptResource *)0) {
        return E_INVALIDARG;
    }
    r->last_msg = MSG_OFFLINE;
    r->offline_count++;
    r->resource_state = CLUSRES_STATE_OFFLINE_PENDING;
    /* OnOffline invokes Offline() if present, then calls DoDisconnect() */
    do_disconnect(r);
    r->last_looks_alive = 0u;
    r->last_is_alive = 0u;
    r->resource_state = CLUSRES_STATE_OFFLINE;
    r->last_hr = S_OK;
    r->last_win32_err = ERROR_SUCCESS;
    g_last_err = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT uint32_t genscript_terminate(uint32_t handle) {
    ScriptResource *r = get_res(handle);
    if (r == (ScriptResource *)0) {
        return E_INVALIDARG;
    }
    r->last_msg = MSG_TERMINATE;
    r->terminate_count++;
    r->last_looks_alive = 0u;
    r->last_is_alive = 0u;
    r->resource_state = CLUSRES_STATE_OFFLINE;
    r->last_hr = S_OK;
    r->last_win32_err = ERROR_SUCCESS;
    g_last_err = ERROR_SUCCESS;
    return S_OK;
}

WASM_EXPORT uint32_t genscript_looks_alive(uint32_t handle, uint32_t script_bool_result) {
    ScriptResource *r = get_res(handle);
    uint32_t cached;
    if (r == (ScriptResource *)0) {
        return 0u;
    }
    /* LooksAlive returns cached m_fLastLooksAlive, then updates from worker */
    cached = r->last_looks_alive;
    r->last_msg = MSG_LOOKSALIVE;
    r->looks_alive_count++;

    if (!r->is_connected || r->dispid_looks_alive == DISPID_UNKNOWN) {
        r->last_hr = DISP_E_MEMBERNOTFOUND;
        r->last_looks_alive = 0u;
        set_log(r, "LooksAlive not implemented");
        return 0u;
    }
    if (script_bool_result != 0u) {
        r->last_hr = S_OK;
        r->last_looks_alive = 1u;
    } else {
        r->last_hr = S_FALSE;
        r->last_looks_alive = 0u;
    }
    return cached;
}

WASM_EXPORT uint32_t genscript_is_alive(uint32_t handle, uint32_t script_bool_result) {
    ScriptResource *r = get_res(handle);
    if (r == (ScriptResource *)0) {
        return 0u;
    }
    r->last_msg = MSG_ISALIVE;
    r->is_alive_count++;

    if (!r->is_connected || r->dispid_is_alive == DISPID_UNKNOWN) {
        r->last_hr = DISP_E_MEMBERNOTFOUND;
        r->last_is_alive = 0u;
        set_log(r, "IsAlive not implemented");
        return 0u;
    }
    if (script_bool_result != 0u) {
        r->last_hr = S_OK;
        r->last_is_alive = 1u;
        return 1u;
    }
    r->last_hr = S_FALSE;
    r->last_is_alive = 0u;
    return 0u;
}

WASM_EXPORT uint32_t genscript_close(uint32_t handle) {
    ScriptResource *r = get_res(handle);
    if (r == (ScriptResource *)0) {
        return E_INVALIDARG;
    }
    r->last_msg = MSG_CLOSE;
    r->close_count++;
    do_disconnect(r);
    if (r->ref_count > 0u) {
        r->ref_count--;
    }
    if (r->ref_count == 0u) {
        reset_resource(r);
        if (g_c_objects > 0u) {
            g_c_objects--;
        }
    }
    g_last_err = ERROR_SUCCESS;
    return S_OK;
}

/* Dispatch through CLRES_V1_FUNCTION_TABLE by index */
WASM_EXPORT uint32_t genscript_dispatch(uint32_t ep_index, uint32_t handle, uint32_t arg0) {
    switch (ep_index) {
    case EP_OPEN:
        return genscript_open(arg0);
    case EP_CLOSE:
        return genscript_close(handle);
    case EP_ONLINE:
        return genscript_online(handle);
    case EP_OFFLINE:
        return genscript_offline(handle);
    case EP_TERMINATE:
        return genscript_terminate(handle);
    case EP_LOOKSALIVE:
        return genscript_looks_alive(handle, arg0);
    case EP_ISALIVE:
        return genscript_is_alive(handle, arg0);
    default:
        return ERROR_INVALID_FUNCTION;
    }
}

/* Resource and resource type control codes matching genscript.cpp */
static uint32_t write_private_prop_fmts(uint32_t out_cap) {
    /*
     * Compact encoding of GenScriptResourcePrivateProperties:
     *   [0..3]  property count (1)
     *   [4..7]  format (CLUSPROP_FORMAT_SZ = 3)
     *   [8..11] flags (RESUTIL_PROPITEM_REQUIRED = 2)
     *   [12..15] name length (4)
     *   [16..20] "Path\0"
     */
    const uint32_t needed = 21u;
    if (out_cap < needed) {
        write_u32_le(&g_io_out[0], needed);
        return ERROR_MORE_DATA;
    }
    write_u32_le(&g_io_out[0], 1u);
    write_u32_le(&g_io_out[4], CLUSPROP_FORMAT_SZ);
    write_u32_le(&g_io_out[8], RESUTIL_PROPITEM_REQUIRED);
    write_u32_le(&g_io_out[12], PARAM_NAME_PATH_LEN);
    g_io_out[16] = (uint8_t)'P';
    g_io_out[17] = (uint8_t)'a';
    g_io_out[18] = (uint8_t)'t';
    g_io_out[19] = (uint8_t)'h';
    g_io_out[20] = 0u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t genscript_resource_control(uint32_t handle, uint32_t ctl_code, uint32_t out_cap) {
    if (get_res(handle) == (ScriptResource *)0) {
        return E_INVALIDARG;
    }
    if (ctl_code == CLUSCTL_RESOURCE_UNKNOWN) {
        return ERROR_SUCCESS;
    }
    if (ctl_code == CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS) {
        return write_private_prop_fmts(out_cap);
    }
    return ERROR_INVALID_FUNCTION;
}

WASM_EXPORT uint32_t genscript_type_control(uint32_t ctl_code, uint32_t out_cap) {
    if (ctl_code == CLUSCTL_RESOURCE_TYPE_UNKNOWN) {
        return ERROR_SUCCESS;
    }
    if (ctl_code == CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS) {
        return write_private_prop_fmts(out_cap);
    }
    return ERROR_INVALID_FUNCTION;
}

/* State inspection exports */
WASM_EXPORT uint32_t genscript_get_script_state(uint32_t handle) {
    ScriptResource *r = get_res(handle);
    return r ? (uint32_t)r->script_state : SCRIPTSTATE_UNINITIALIZED;
}

WASM_EXPORT uint32_t genscript_get_resource_state(uint32_t handle) {
    ScriptResource *r = get_res(handle);
    return r ? r->resource_state : CLUSRES_STATE_UNKNOWN;
}

WASM_EXPORT uint32_t genscript_get_last_hr(uint32_t handle) {
    ScriptResource *r = get_res(handle);
    return r ? r->last_hr : E_INVALIDARG;
}

WASM_EXPORT uint32_t genscript_get_last_msg(uint32_t handle) {
    ScriptResource *r = get_res(handle);
    return r ? r->last_msg : MSG_UNKNOWN;
}

WASM_EXPORT uint32_t genscript_get_engine_id(uint32_t handle) {
    ScriptResource *r = get_res(handle);
    return r ? (uint32_t)r->engine_id : ENGINE_NONE;
}

WASM_EXPORT uint32_t genscript_get_last_looks_alive(uint32_t handle) {
    ScriptResource *r = get_res(handle);
    return r ? (uint32_t)r->last_looks_alive : 0u;
}

/*
 * CResourceObject automation property bag (resourceobject.cpp).
 * Static automation DISPIDs: 0=Name, 1=LogInformation, 2=AddProperty, 3=RemoveProperty.
 * Private properties use DISPID = STATIC_AUTOMATION_METHODS + slot.
 */
WASM_EXPORT uint32_t genscript_get_dispid(uint32_t handle, uint32_t name_len) {
    ScriptResource *r = get_res(handle);
    int32_t idx;
    if (r == (ScriptResource *)0 || name_len == 0u || name_len > IO_BUF_SIZE) {
        return DISPID_UNKNOWN;
    }
    if (eq_icase_cstr(g_io_in, name_len, "Name")) {
        return DISPID_NAME;
    }
    if (eq_icase_cstr(g_io_in, name_len, "LogInformation")) {
        return DISPID_LOG_INFORMATION;
    }
    if (eq_icase_cstr(g_io_in, name_len, "AddProperty")) {
        return DISPID_ADD_PROPERTY;
    }
    if (eq_icase_cstr(g_io_in, name_len, "RemoveProperty")) {
        return DISPID_REMOVE_PROPERTY;
    }
    idx = find_prop_index(r, g_io_in, name_len);
    if (idx < 0) {
        return DISPID_UNKNOWN;
    }
    return STATIC_AUTOMATION_METHODS + (uint32_t)idx;
}

WASM_EXPORT uint32_t genscript_prop_add(
    uint32_t handle,
    uint32_t name_len,
    uint32_t vt_type,
    uint32_t val_len,
    uint32_t dword_val
) {
    ScriptResource *r = get_res(handle);
    int32_t existing;
    uint32_t slot = MAX_PROPS;
    uint32_t i;
    uint32_t reg_type;

    if (r == (ScriptResource *)0) {
        return E_INVALIDARG;
    }
    if (name_len == 0u || name_len >= MAX_PROP_NAME_LEN || name_len > IO_BUF_SIZE) {
        return E_INVALIDARG;
    }

    /* Map VARTYPE to registry type matching CResourceObject::AddPrivateProperty */
    switch (vt_type) {
    case VT_EMPTY:
        reg_type = REG_SZ;
        val_len = 0u;
        break;
    case VT_I2:
    case VT_I4:
    case VT_BOOL:
    case VT_UI1:
    case VT_UI2:
    case VT_UI4:
    case VT_INT:
    case VT_UINT:
        reg_type = REG_DWORD;
        break;
    case VT_BSTR:
        reg_type = REG_SZ;
        break;
    default:
        return E_INVALIDARG;
    }

    if (reg_type == REG_SZ && (val_len >= MAX_PROP_VAL_LEN || name_len + val_len > IO_BUF_SIZE)) {
        return E_INVALIDARG;
    }

    existing = find_prop_index(r, g_io_in, name_len);
    if (existing >= 0) {
        slot = (uint32_t)existing;
    } else {
        for (i = 0u; i < MAX_PROPS; i++) {
            if (!r->props[i].used) {
                slot = i;
                break;
            }
        }
        if (slot == MAX_PROPS) {
            return E_OUTOFMEMORY;
        }
    }

    r->props[slot].used = 1u;
    r->props[slot].type = (uint8_t)reg_type;
    r->props[slot].name_len = name_len;
    copy_bytes(r->props[slot].name, g_io_in, name_len);
    r->props[slot].name[name_len] = 0u;

    if (reg_type == REG_DWORD) {
        r->props[slot].dword_val = dword_val;
        r->props[slot].val_len = 4u;
        write_u32_le(r->props[slot].val, dword_val);
    } else {
        r->props[slot].dword_val = 0u;
        r->props[slot].val_len = val_len;
        if (val_len > 0u) {
            copy_bytes(r->props[slot].val, &g_io_in[name_len], val_len);
        }
        r->props[slot].val[val_len] = 0u;
    }
    return S_OK;
}

WASM_EXPORT uint32_t genscript_prop_add_raw(
    uint32_t handle,
    uint32_t name_len,
    uint32_t reg_type,
    uint32_t val_len
) {
    ScriptResource *r = get_res(handle);
    int32_t existing;
    uint32_t slot = MAX_PROPS;
    uint32_t i;

    if (r == (ScriptResource *)0) {
        return E_INVALIDARG;
    }
    if (name_len == 0u || name_len >= MAX_PROP_NAME_LEN || val_len >= MAX_PROP_VAL_LEN || name_len + val_len > IO_BUF_SIZE) {
        return E_INVALIDARG;
    }
    existing = find_prop_index(r, g_io_in, name_len);
    if (existing >= 0) {
        slot = (uint32_t)existing;
    } else {
        for (i = 0u; i < MAX_PROPS; i++) {
            if (!r->props[i].used) {
                slot = i;
                break;
            }
        }
        if (slot == MAX_PROPS) {
            return E_OUTOFMEMORY;
        }
    }
    r->props[slot].used = 1u;
    r->props[slot].type = (uint8_t)reg_type;
    r->props[slot].name_len = name_len;
    r->props[slot].val_len = val_len;
    copy_bytes(r->props[slot].name, g_io_in, name_len);
    r->props[slot].name[name_len] = 0u;
    if (val_len > 0u) {
        copy_bytes(r->props[slot].val, &g_io_in[name_len], val_len);
    }
    r->props[slot].val[val_len] = 0u;
    r->props[slot].dword_val = (reg_type == REG_DWORD && val_len >= 4u) ? read_u32_le(r->props[slot].val) : 0u;
    return S_OK;
}

WASM_EXPORT uint32_t genscript_prop_read(uint32_t handle, uint32_t dispid) {
    ScriptResource *r = get_res(handle);
    uint32_t slot;
    ScriptProp *p;

    if (r == (ScriptResource *)0) {
        return E_INVALIDARG;
    }
    if (dispid == DISPID_NAME) {
        write_u32_le(&g_io_out[0], VT_BSTR);
        write_u32_le(&g_io_out[4], r->name_len);
        copy_bytes(&g_io_out[8], r->name, r->name_len);
        g_io_out[8u + r->name_len] = 0u;
        return S_OK;
    }
    if (dispid < STATIC_AUTOMATION_METHODS) {
        return DISP_E_MEMBERNOTFOUND;
    }
    slot = dispid - STATIC_AUTOMATION_METHODS;
    if (slot >= MAX_PROPS || !r->props[slot].used) {
        return DISP_E_UNKNOWNNAME;
    }
    p = &r->props[slot];
    switch (p->type) {
    case REG_DWORD:
        write_u32_le(&g_io_out[0], VT_I4);
        write_u32_le(&g_io_out[4], p->dword_val);
        return S_OK;
    case REG_SZ:
    case REG_EXPAND_SZ:
        write_u32_le(&g_io_out[0], VT_BSTR);
        write_u32_le(&g_io_out[4], p->val_len);
        copy_bytes(&g_io_out[8], p->val, p->val_len);
        g_io_out[8u + p->val_len] = 0u;
        return S_OK;
    case REG_MULTI_SZ:
        write_u32_le(&g_io_out[0], VT_SAFEARRAY);
        write_u32_le(&g_io_out[4], p->val_len);
        copy_bytes(&g_io_out[8], p->val, p->val_len);
        return S_OK;
    case REG_BINARY:
    default:
        return HR_FROM_WIN32(ERROR_INVALID_DATATYPE);
    }
}

WASM_EXPORT uint32_t genscript_prop_write(
    uint32_t handle,
    uint32_t dispid,
    uint32_t vt_type,
    uint32_t val_len,
    uint32_t dword_val
) {
    ScriptResource *r = get_res(handle);
    uint32_t slot;
    ScriptProp *p;

    if (r == (ScriptResource *)0) {
        return E_INVALIDARG;
    }
    if (dispid < STATIC_AUTOMATION_METHODS) {
        return DISP_E_MEMBERNOTFOUND;
    }
    slot = dispid - STATIC_AUTOMATION_METHODS;
    if (slot >= MAX_PROPS || !r->props[slot].used) {
        return DISP_E_UNKNOWNNAME;
    }
    p = &r->props[slot];
    switch (p->type) {
    case REG_DWORD:
        if (vt_type != VT_I4 && vt_type != VT_UI4 && vt_type != VT_I2 && vt_type != VT_BOOL) {
            return DISP_E_TYPEMISMATCH;
        }
        p->dword_val = dword_val;
        p->val_len = 4u;
        write_u32_le(p->val, dword_val);
        return S_OK;
    case REG_SZ:
    case REG_EXPAND_SZ:
        if (vt_type != VT_BSTR) {
            return DISP_E_TYPEMISMATCH;
        }
        if (val_len >= MAX_PROP_VAL_LEN || val_len > IO_BUF_SIZE) {
            return E_INVALIDARG;
        }
        p->val_len = val_len;
        if (val_len > 0u) {
            copy_bytes(p->val, g_io_in, val_len);
        }
        p->val[val_len] = 0u;
        return S_OK;
    case REG_MULTI_SZ:
    case REG_BINARY:
    default:
        /* CResourceObject::WritePrivateProperty rejects MULTI_SZ and BINARY */
        return HR_FROM_WIN32(ERROR_INVALID_DATATYPE);
    }
}

WASM_EXPORT uint32_t genscript_prop_remove(uint32_t handle, uint32_t name_len) {
    ScriptResource *r = get_res(handle);
    int32_t idx;
    if (r == (ScriptResource *)0 || name_len == 0u || name_len > IO_BUF_SIZE) {
        return E_INVALIDARG;
    }
    idx = find_prop_index(r, g_io_in, name_len);
    if (idx < 0) {
        return DISP_E_UNKNOWNNAME;
    }
    r->props[(uint32_t)idx].used = 0u;
    r->props[(uint32_t)idx].type = REG_NONE;
    r->props[(uint32_t)idx].name_len = 0u;
    r->props[(uint32_t)idx].val_len = 0u;
    r->props[(uint32_t)idx].dword_val = 0u;
    return S_OK;
}
