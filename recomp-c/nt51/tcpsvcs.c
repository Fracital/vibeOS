/*
 * tcpsvcs.c - Windows XP SP1 TCP/IP Services host (tcpsvcs.exe)
 * Standalone freestanding C->WASM port of the service dispatch table,
 * RPC server listen reference counting, service DLL launch/unload path,
 * service control state machine, AbortService reporting, and stats.
 *
 * Source references (NT 5.1 XPSP1):
 *   net/tcpip/services/exe/main.c   - TcpServiceDispatchTable, DLL names,
 *                                     TcpsvcStartRpcServerListen,
 *                                     TcpsvcStopRpcServerListen,
 *                                     main(), StartDns/StartSimpTcp/
 *                                     StartDhcpServer/StartFtpSvc/
 *                                     StartLpdSvc/StartBinlSvc,
 *                                     TcpsvcsStartService, DummyCtrlHandler,
 *                                     AbortService
 *   net/inc/tcpsvcs.h               - TCPSVCS_ENTRY_POINT_STRING,
 *                                     TCPSVCS_RPC_PIPE, TCPSVCS_GLOBAL_DATA
 *   public/sdk/inc/winsvc.h         - SERVICE_STOPPED..SERVICE_PAUSED,
 *                                     SERVICE_CONTROL_STOP..SHUTDOWN
 *   public/sdk/inc/winnt.h          - SERVICE_WIN32 (0x30)
 *   public/sdk/inc/winbase.h        - SEM_FAILCRITICALERRORS,
 *                                     SEM_NOOPENFILEERRORBOX, MAX_PATH
 *   public/sdk/inc/rpcdce.h         - RPC_C_LISTEN_MAX_CALLS_DEFAULT (1234)
 *   public/sdk/inc/rpcnterr.h       - RPC_S_OK (0)
 *   public/sdk/inc/winerror.h       - ERROR_* status codes
 *
 * ABI notes:
 *   All exported params and returns use uint32_t (no signext i8).
 *   Buffers and tables are static globals (64 KiB wasm stack).
 *   Static byte loops avoid memcpy/memset imports.
 *   No 64-bit arithmetic avoids __multi3 imports.
 */

typedef unsigned char uint8_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 constants (main.c, tcpsvcs.h, winsvc.h, winbase.h, rpcdce.h) */
/* ------------------------------------------------------------------ */

#define TCPSVCS_SERVICE_COUNT           6u
#define TCPSVCS_MAX_DLL_NAME_LEN        12u  /* ASSERT(lstrlen(DllName) <= 12) in main.c */
#define TCPSVCS_MAX_PATH                260u /* MAX_PATH in windef.h */
#define TCPSVCS_DLL_PATH_CAP            (TCPSVCS_MAX_PATH + TCPSVCS_MAX_DLL_NAME_LEN + 3u)
#define TCPSVCS_UNLOAD_DELAY_MS         2000u /* Sleep(2000) before FreeLibrary in main.c */
#define TCPSVCS_RPC_MIN_THREADS         1u    /* RpcServerListen(1, ...) in main.c */
#define RPC_C_LISTEN_MAX_CALLS_DEFAULT  1234u
#define RPC_S_OK                        0u

/* SetErrorMode flags used in main() */
#define SEM_FAILCRITICALERRORS          0x0001u
#define SEM_NOOPENFILEERRORBOX          0x8000u
#define TCPSVCS_ERROR_MODE              (SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX)

/* SERVICE_WIN32 type (winnt.h) */
#define SERVICE_WIN32_OWN_PROCESS       0x00000010u
#define SERVICE_WIN32_SHARE_PROCESS     0x00000020u
#define SERVICE_WIN32                   (SERVICE_WIN32_OWN_PROCESS | SERVICE_WIN32_SHARE_PROCESS)

/* Service states (winsvc.h) */
#define SERVICE_STOPPED                 0x00000001u
#define SERVICE_START_PENDING           0x00000002u
#define SERVICE_STOP_PENDING            0x00000003u
#define SERVICE_RUNNING                 0x00000004u
#define SERVICE_CONTINUE_PENDING        0x00000005u
#define SERVICE_PAUSE_PENDING           0x00000006u
#define SERVICE_PAUSED                  0x00000007u

/* Service control opcodes (winsvc.h) */
#define SERVICE_CONTROL_STOP            0x00000001u
#define SERVICE_CONTROL_PAUSE           0x00000002u
#define SERVICE_CONTROL_CONTINUE        0x00000003u
#define SERVICE_CONTROL_INTERROGATE     0x00000004u
#define SERVICE_CONTROL_SHUTDOWN        0x00000005u

/* Win32 error codes (winerror.h) */
#define ERROR_SUCCESS                   0u
#define ERROR_NOT_READY                 21u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_INSUFFICIENT_BUFFER       122u
#define ERROR_MOD_NOT_FOUND             126u
#define ERROR_PROC_NOT_FOUND            127u
#define ERROR_INVALID_SERVICE_CONTROL   1052u
#define ERROR_SERVICE_ALREADY_RUNNING   1056u
#define ERROR_SERVICE_DOES_NOT_EXIST    1060u
#define ERROR_SERVICE_NOT_ACTIVE        1062u

#define TCPSVCS_INVALID_INDEX           0xFFFFFFFFu

/* IO scratch buffer size for string exchange */
#define TCPSVCS_IO_BUF_SIZE             512u

/* Stat selector IDs for tcpsvcs_get_stat() */
#define TCPSVCS_STAT_INITIALIZED        0u
#define TCPSVCS_STAT_DISPATCHER_ACTIVE  1u
#define TCPSVCS_STAT_ERROR_MODE         2u
#define TCPSVCS_STAT_RPC_REFCOUNT       3u
#define TCPSVCS_STAT_RPC_LISTENING      4u
#define TCPSVCS_STAT_RPC_START_CALLS    5u
#define TCPSVCS_STAT_RPC_STOP_CALLS     6u
#define TCPSVCS_STAT_RPC_WAIT_CALLS     7u
#define TCPSVCS_STAT_CS_ENTERS          8u
#define TCPSVCS_STAT_CS_LEAVES          9u
#define TCPSVCS_STAT_TOTAL_STARTS       10u
#define TCPSVCS_STAT_TOTAL_STOPS        11u
#define TCPSVCS_STAT_TOTAL_ABORTS       12u
#define TCPSVCS_STAT_TOTAL_CONTROLS     13u
#define TCPSVCS_STAT_DUMMY_CTRL_REGS    14u
#define TCPSVCS_STAT_DLL_LOADS          15u
#define TCPSVCS_STAT_DLL_UNLOADS        16u
#define TCPSVCS_STAT_ACTIVE_SERVICES    17u
#define TCPSVCS_STAT_LOADED_DLLS        18u

/* ------------------------------------------------------------------ */
/* Dispatch table entry (matches TcpServiceDispatchTable in main.c)   */
/* ------------------------------------------------------------------ */

typedef struct {
    const char *service_name;
    const char *dll_name;
    const char *thunk_name;
    uint32_t default_controls;
} TCPSVCS_DISPATCH_ENTRY;

static const TCPSVCS_DISPATCH_ENTRY g_dispatch_table[TCPSVCS_SERVICE_COUNT] = {
    { "Dns",        "dnssvc.dll",   "StartDns",        SERVICE_CONTROL_STOP | SERVICE_CONTROL_PAUSE | SERVICE_CONTROL_CONTINUE | SERVICE_CONTROL_SHUTDOWN },
    { "SimpTcp",    "simptcp.dll",  "StartSimpTcp",    SERVICE_CONTROL_STOP | SERVICE_CONTROL_PAUSE | SERVICE_CONTROL_CONTINUE },
    { "DhcpServer", "dhcpssvc.dll", "StartDhcpServer", SERVICE_CONTROL_STOP | SERVICE_CONTROL_PAUSE | SERVICE_CONTROL_CONTINUE | SERVICE_CONTROL_SHUTDOWN },
    { "FtpSvc",     "ftpsvc.dll",   "StartFtpSvc",     SERVICE_CONTROL_STOP | SERVICE_CONTROL_PAUSE | SERVICE_CONTROL_CONTINUE | SERVICE_CONTROL_SHUTDOWN },
    { "LpdSvc",     "lpdsvc.dll",   "StartLpdSvc",     SERVICE_CONTROL_STOP },
    { "BinlSvc",    "binlsvc.dll",  "StartBinlSvc",    SERVICE_CONTROL_STOP | SERVICE_CONTROL_SHUTDOWN }
};

static const char g_entry_point_name[] = "ServiceEntry";
static const char g_rpc_pipe_name[] = "nttcpsvcs";
static const char g_default_sysdir[] = "C:\\WINDOWS\\system32";

/* ------------------------------------------------------------------ */
/* Service runtime state (models SERVICE_STATUS + DLL lifecycle)      */
/* ------------------------------------------------------------------ */

typedef struct {
    uint32_t service_type;
    uint32_t current_state;
    uint32_t controls_accepted;
    uint32_t win32_exit_code;
    uint32_t specific_exit_code;
    uint32_t check_point;
    uint32_t wait_hint;
    uint32_t dll_loaded;
    uint32_t entry_invoked;
    uint32_t rpc_held;
    uint32_t unload_remaining_ms;
    uint32_t start_count;
    uint32_t stop_count;
    uint32_t abort_count;
    uint32_t last_argc;
    uint32_t last_control;
} TCPSVCS_SERVICE_STATE;

/* Global state mirroring main.c globals */
static uint32_t g_initialized = 0u;
static uint32_t g_dispatcher_active = 0u;
static uint32_t g_error_mode = 0u;
static uint32_t g_rpc_num_listen_called = 0u; /* TcpSvcsGlobalNumRpcListenCalled */
static uint32_t g_rpc_listening = 0u;
static uint32_t g_rpc_next_start_err = RPC_S_OK;
static uint32_t g_rpc_next_stop_err = RPC_S_OK;
static uint32_t g_rpc_next_wait_err = RPC_S_OK;
static uint32_t g_rpc_start_calls = 0u;
static uint32_t g_rpc_stop_calls = 0u;
static uint32_t g_rpc_wait_calls = 0u;
static uint32_t g_cs_enters = 0u;
static uint32_t g_cs_leaves = 0u;
static uint32_t g_total_starts = 0u;
static uint32_t g_total_stops = 0u;
static uint32_t g_total_aborts = 0u;
static uint32_t g_total_controls = 0u;
static uint32_t g_dummy_ctrl_regs = 0u;
static uint32_t g_dll_loads = 0u;
static uint32_t g_dll_unloads = 0u;

static TCPSVCS_SERVICE_STATE g_services[TCPSVCS_SERVICE_COUNT];
static uint8_t g_sysdir[TCPSVCS_MAX_PATH];
static uint32_t g_sysdir_len = 0u;
static uint8_t g_dll_path_buf[TCPSVCS_DLL_PATH_CAP];
static uint8_t g_io_buf[TCPSVCS_IO_BUF_SIZE];

/* ------------------------------------------------------------------ */
/* Freestanding byte/string helpers (no libc, no memcpy/memset)       */
/* ------------------------------------------------------------------ */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t str_len(const char *s) {
    uint32_t n = 0u;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t ascii_ieq(const char *a, const uint8_t *b, uint32_t b_len) {
    uint32_t i = 0u;
    while (i < b_len && a[i] != '\0') {
        if (ascii_lower((uint8_t)a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
        i++;
    }
    return (i == b_len && a[i] == '\0') ? 1u : 0u;
}

static uint32_t write_cstr_to_io(const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0' && i + 1u < TCPSVCS_IO_BUF_SIZE) {
        g_io_buf[i] = (uint8_t)s[i];
        i++;
    }
    g_io_buf[i] = 0u;
    return i;
}

static void reset_service_slot(uint32_t idx) {
    TCPSVCS_SERVICE_STATE *st = &g_services[idx];
    st->service_type = SERVICE_WIN32;
    st->current_state = SERVICE_STOPPED;
    st->controls_accepted = g_dispatch_table[idx].default_controls;
    st->win32_exit_code = ERROR_SUCCESS;
    st->specific_exit_code = 0u;
    st->check_point = 0u;
    st->wait_hint = 0u;
    st->dll_loaded = 0u;
    st->entry_invoked = 0u;
    st->rpc_held = 0u;
    st->unload_remaining_ms = 0u;
    st->start_count = 0u;
    st->stop_count = 0u;
    st->abort_count = 0u;
    st->last_argc = 0u;
    st->last_control = 0u;
}

/* ------------------------------------------------------------------ */
/* Critical section & AbortService internal helpers                   */
/* ------------------------------------------------------------------ */

static void enter_rpc_cs(void) {
    g_cs_enters++;
}

static void leave_rpc_cs(void) {
    g_cs_leaves++;
}

static void abort_service_internal(uint32_t idx, uint32_t error_code) {
    TCPSVCS_SERVICE_STATE *st = &g_services[idx];

    /* AbortService() in net/tcpip/services/exe/main.c */
    st->service_type = SERVICE_WIN32;
    st->current_state = SERVICE_STOPPED;
    st->controls_accepted = SERVICE_CONTROL_STOP;
    st->check_point = 0u;
    st->wait_hint = 0u;
    st->win32_exit_code = error_code;
    st->specific_exit_code = 0u;
    st->abort_count++;
    g_dummy_ctrl_regs++; /* RegisterServiceCtrlHandler(..., DummyCtrlHandler) */
    g_total_aborts++;
}

static uint32_t build_dll_path_internal(uint32_t idx, uint8_t *out, uint32_t out_cap) {
    const char *dll = g_dispatch_table[idx].dll_name;
    uint32_t dll_len = str_len(dll);
    uint32_t need_slash = 0u;
    uint32_t i;
    uint32_t pos = 0u;

    /* ASSERT(lstrlen(DllName) <= 12) in TcpsvcsStartService */
    if (dll_len > TCPSVCS_MAX_DLL_NAME_LEN) {
        return 0u;
    }
    if (g_sysdir_len == 0u) {
        return 0u;
    }
    if (g_sysdir[g_sysdir_len - 1u] != (uint8_t)'\\') {
        need_slash = 1u;
    }
    if (g_sysdir_len + need_slash + dll_len + 1u > out_cap) {
        return 0u;
    }
    for (i = 0u; i < g_sysdir_len; i++) {
        out[pos++] = g_sysdir[i];
    }
    if (need_slash != 0u) {
        out[pos++] = (uint8_t)'\\';
    }
    for (i = 0u; i < dll_len; i++) {
        out[pos++] = (uint8_t)dll[i];
    }
    out[pos] = 0u;
    return pos;
}

/* ------------------------------------------------------------------ */
/* Host initialization & teardown (models main() in main.c)           */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tcpsvcs_init(void) {
    uint32_t i;
    uint32_t def_len = str_len(g_default_sysdir);

    g_error_mode = TCPSVCS_ERROR_MODE;
    g_rpc_num_listen_called = 0u;
    g_rpc_listening = 0u;
    g_rpc_next_start_err = RPC_S_OK;
    g_rpc_next_stop_err = RPC_S_OK;
    g_rpc_next_wait_err = RPC_S_OK;
    g_rpc_start_calls = 0u;
    g_rpc_stop_calls = 0u;
    g_rpc_wait_calls = 0u;
    g_cs_enters = 0u;
    g_cs_leaves = 0u;
    g_total_starts = 0u;
    g_total_stops = 0u;
    g_total_aborts = 0u;
    g_total_controls = 0u;
    g_dummy_ctrl_regs = 0u;
    g_dll_loads = 0u;
    g_dll_unloads = 0u;

    zero_bytes(g_sysdir, TCPSVCS_MAX_PATH);
    for (i = 0u; i < def_len && i + 1u < TCPSVCS_MAX_PATH; i++) {
        g_sysdir[i] = (uint8_t)g_default_sysdir[i];
    }
    g_sysdir[i] = 0u;
    g_sysdir_len = i;

    zero_bytes(g_dll_path_buf, TCPSVCS_DLL_PATH_CAP);
    zero_bytes(g_io_buf, TCPSVCS_IO_BUF_SIZE);

    for (i = 0u; i < TCPSVCS_SERVICE_COUNT; i++) {
        reset_service_slot(i);
    }

    g_initialized = 1u;
    g_dispatcher_active = 1u;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t tcpsvcs_reset(void) {
    return tcpsvcs_init();
}

WASM_EXPORT uint32_t tcpsvcs_stop_dispatcher(void) {
    uint32_t i;
    if (g_initialized == 0u) {
        return ERROR_NOT_READY;
    }
    for (i = 0u; i < TCPSVCS_SERVICE_COUNT; i++) {
        if (g_services[i].current_state != SERVICE_STOPPED) {
            return ERROR_SERVICE_ALREADY_RUNNING;
        }
    }
    g_dispatcher_active = 0u;
    return ERROR_SUCCESS;
}

/* ------------------------------------------------------------------ */
/* Dispatch table & metadata queries                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tcpsvcs_get_service_count(void) {
    return TCPSVCS_SERVICE_COUNT;
}

WASM_EXPORT uint32_t tcpsvcs_get_error_mode(void) {
    return g_error_mode;
}

WASM_EXPORT uint32_t tcpsvcs_get_dispatcher_active(void) {
    return g_dispatcher_active;
}

WASM_EXPORT uint32_t tcpsvcs_get_io_buf_ptr(void) {
    return (uint32_t)g_io_buf;
}

WASM_EXPORT uint32_t tcpsvcs_get_io_buf_size(void) {
    return TCPSVCS_IO_BUF_SIZE;
}

WASM_EXPORT uint32_t tcpsvcs_get_service_name(uint32_t idx) {
    if (idx >= TCPSVCS_SERVICE_COUNT) {
        return 0u;
    }
    return write_cstr_to_io(g_dispatch_table[idx].service_name);
}

WASM_EXPORT uint32_t tcpsvcs_get_service_dll(uint32_t idx) {
    if (idx >= TCPSVCS_SERVICE_COUNT) {
        return 0u;
    }
    return write_cstr_to_io(g_dispatch_table[idx].dll_name);
}

WASM_EXPORT uint32_t tcpsvcs_get_service_thunk(uint32_t idx) {
    if (idx >= TCPSVCS_SERVICE_COUNT) {
        return 0u;
    }
    return write_cstr_to_io(g_dispatch_table[idx].thunk_name);
}

WASM_EXPORT uint32_t tcpsvcs_get_entry_point_name(void) {
    return write_cstr_to_io(g_entry_point_name);
}

WASM_EXPORT uint32_t tcpsvcs_get_rpc_pipe_name(void) {
    return write_cstr_to_io(g_rpc_pipe_name);
}

WASM_EXPORT uint32_t tcpsvcs_find_service(uint32_t name_len) {
    uint32_t i;
    if (name_len == 0u || name_len >= TCPSVCS_IO_BUF_SIZE) {
        return TCPSVCS_INVALID_INDEX;
    }
    for (i = 0u; i < TCPSVCS_SERVICE_COUNT; i++) {
        if (ascii_ieq(g_dispatch_table[i].service_name, g_io_buf, name_len) != 0u) {
            return i;
        }
    }
    return TCPSVCS_INVALID_INDEX;
}

WASM_EXPORT uint32_t tcpsvcs_find_service_by_dll(uint32_t name_len) {
    uint32_t i;
    if (name_len == 0u || name_len >= TCPSVCS_IO_BUF_SIZE) {
        return TCPSVCS_INVALID_INDEX;
    }
    for (i = 0u; i < TCPSVCS_SERVICE_COUNT; i++) {
        if (ascii_ieq(g_dispatch_table[i].dll_name, g_io_buf, name_len) != 0u) {
            return i;
        }
    }
    return TCPSVCS_INVALID_INDEX;
}

WASM_EXPORT uint32_t tcpsvcs_set_sysdir(uint32_t path_len) {
    uint32_t i;
    if (path_len == 0u || path_len >= TCPSVCS_MAX_PATH || path_len >= TCPSVCS_IO_BUF_SIZE) {
        return ERROR_INVALID_PARAMETER;
    }
    zero_bytes(g_sysdir, TCPSVCS_MAX_PATH);
    for (i = 0u; i < path_len; i++) {
        g_sysdir[i] = g_io_buf[i];
    }
    g_sysdir[path_len] = 0u;
    g_sysdir_len = path_len;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t tcpsvcs_build_dll_path(uint32_t idx) {
    uint32_t len;
    if (idx >= TCPSVCS_SERVICE_COUNT) {
        return 0u;
    }
    len = build_dll_path_internal(idx, g_io_buf, TCPSVCS_IO_BUF_SIZE);
    return len;
}

/* ------------------------------------------------------------------ */
/* RPC server listen refcounting (TcpsvcStart/StopRpcServerListen)    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tcpsvcs_rpc_set_next_errors(uint32_t start_err, uint32_t stop_err, uint32_t wait_err) {
    g_rpc_next_start_err = start_err;
    g_rpc_next_stop_err = stop_err;
    g_rpc_next_wait_err = wait_err;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t tcpsvcs_rpc_start_listen(void) {
    uint32_t status = RPC_S_OK;

    if (g_initialized == 0u) {
        return ERROR_NOT_READY;
    }

    enter_rpc_cs();

    if (g_rpc_num_listen_called == 0u) {
        g_rpc_start_calls++;
        status = g_rpc_next_start_err;
        g_rpc_next_start_err = RPC_S_OK;
        if (status == RPC_S_OK) {
            g_rpc_listening = 1u;
        }
    }

    /* Matches main.c: refcount increments unconditionally on start call. */
    g_rpc_num_listen_called++;

    leave_rpc_cs();
    return status;
}

WASM_EXPORT uint32_t tcpsvcs_rpc_stop_listen(void) {
    uint32_t status = RPC_S_OK;

    if (g_initialized == 0u) {
        return ERROR_NOT_READY;
    }

    enter_rpc_cs();

    if (g_rpc_num_listen_called != 0u) {
        g_rpc_num_listen_called--;

        if (g_rpc_num_listen_called == 0u) {
            g_rpc_stop_calls++;
            status = g_rpc_next_stop_err;
            g_rpc_next_stop_err = RPC_S_OK;

            if (status == RPC_S_OK) {
                g_rpc_wait_calls++;
                status = g_rpc_next_wait_err;
                g_rpc_next_wait_err = RPC_S_OK;
                g_rpc_listening = 0u;
            }
        }
    }

    leave_rpc_cs();
    return status;
}

WASM_EXPORT uint32_t tcpsvcs_rpc_get_refcount(void) {
    return g_rpc_num_listen_called;
}

WASM_EXPORT uint32_t tcpsvcs_rpc_is_listening(void) {
    return g_rpc_listening;
}

WASM_EXPORT uint32_t tcpsvcs_rpc_get_min_threads(void) {
    return TCPSVCS_RPC_MIN_THREADS;
}

WASM_EXPORT uint32_t tcpsvcs_rpc_get_max_calls(void) {
    return RPC_C_LISTEN_MAX_CALLS_DEFAULT;
}

/* ------------------------------------------------------------------ */
/* Service lifecycle (TcpsvcsStartService, AbortService, controls)    */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tcpsvcs_service_start(uint32_t idx, uint32_t argc, uint32_t load_err, uint32_t proc_err) {
    TCPSVCS_SERVICE_STATE *st;
    uint32_t path_len;

    if (g_initialized == 0u) {
        return ERROR_NOT_READY;
    }
    if (g_dispatcher_active == 0u) {
        return ERROR_NOT_READY;
    }
    if (idx >= TCPSVCS_SERVICE_COUNT) {
        return ERROR_SERVICE_DOES_NOT_EXIST;
    }

    st = &g_services[idx];
    if (st->current_state == SERVICE_RUNNING || st->current_state == SERVICE_PAUSED ||
        st->current_state == SERVICE_START_PENDING || st->current_state == SERVICE_STOP_PENDING) {
        return ERROR_SERVICE_ALREADY_RUNNING;
    }

    path_len = build_dll_path_internal(idx, g_dll_path_buf, TCPSVCS_DLL_PATH_CAP);
    if (path_len == 0u) {
        abort_service_internal(idx, ERROR_INSUFFICIENT_BUFFER);
        return ERROR_INSUFFICIENT_BUFFER;
    }

    st->last_argc = argc;

    /* LoadLibrary(DllPath) failure path */
    if (load_err != ERROR_SUCCESS) {
        abort_service_internal(idx, load_err);
        return load_err;
    }

    st->dll_loaded = 1u;
    st->unload_remaining_ms = 0u;
    g_dll_loads++;

    /* GetProcAddress(dllHandle, "ServiceEntry") failure path.
     * In main.c this aborts the service, sleeps 2000ms, then FreeLibrary(). */
    if (proc_err != ERROR_SUCCESS) {
        abort_service_internal(idx, proc_err);
        st->unload_remaining_ms = TCPSVCS_UNLOAD_DELAY_MS;
        return proc_err;
    }

    st->service_type = SERVICE_WIN32;
    st->current_state = SERVICE_RUNNING;
    st->controls_accepted = g_dispatch_table[idx].default_controls;
    st->win32_exit_code = ERROR_SUCCESS;
    st->specific_exit_code = 0u;
    st->check_point = 0u;
    st->wait_hint = 0u;
    st->entry_invoked = 1u;
    st->start_count++;
    g_total_starts++;
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t tcpsvcs_service_control(uint32_t idx, uint32_t opcode) {
    TCPSVCS_SERVICE_STATE *st;

    if (g_initialized == 0u) {
        return ERROR_NOT_READY;
    }
    if (idx >= TCPSVCS_SERVICE_COUNT) {
        return ERROR_SERVICE_DOES_NOT_EXIST;
    }

    st = &g_services[idx];
    if (st->current_state == SERVICE_STOPPED) {
        return ERROR_SERVICE_NOT_ACTIVE;
    }

    g_total_controls++;
    st->last_control = opcode;

    if (opcode == SERVICE_CONTROL_INTERROGATE) {
        return ERROR_SUCCESS;
    }

    if ((st->controls_accepted & opcode) == 0u) {
        return ERROR_INVALID_SERVICE_CONTROL;
    }

    if (opcode == SERVICE_CONTROL_STOP || opcode == SERVICE_CONTROL_SHUTDOWN) {
        st->current_state = SERVICE_STOPPED;
        st->win32_exit_code = ERROR_SUCCESS;
        st->entry_invoked = 0u;
        st->stop_count++;
        g_total_stops++;

        /* Release any per-service RPC listen ref on shutdown/stop. */
        if (st->rpc_held != 0u) {
            st->rpc_held = 0u;
            (void)tcpsvcs_rpc_stop_listen();
        }

        /* Schedule the 2000ms delay before FreeLibrary() from main.c. */
        if (st->dll_loaded != 0u) {
            st->unload_remaining_ms = TCPSVCS_UNLOAD_DELAY_MS;
        }
        return ERROR_SUCCESS;
    }

    if (opcode == SERVICE_CONTROL_PAUSE) {
        if (st->current_state != SERVICE_RUNNING) {
            return ERROR_INVALID_SERVICE_CONTROL;
        }
        st->current_state = SERVICE_PAUSED;
        return ERROR_SUCCESS;
    }

    if (opcode == SERVICE_CONTROL_CONTINUE) {
        if (st->current_state != SERVICE_PAUSED) {
            return ERROR_INVALID_SERVICE_CONTROL;
        }
        st->current_state = SERVICE_RUNNING;
        return ERROR_SUCCESS;
    }

    return ERROR_INVALID_SERVICE_CONTROL;
}

WASM_EXPORT uint32_t tcpsvcs_service_tick_unload(uint32_t idx, uint32_t delta_ms) {
    TCPSVCS_SERVICE_STATE *st;

    if (idx >= TCPSVCS_SERVICE_COUNT) {
        return 0u;
    }
    st = &g_services[idx];
    if (st->dll_loaded == 0u || st->current_state != SERVICE_STOPPED) {
        return 0u;
    }
    if (delta_ms >= st->unload_remaining_ms) {
        st->unload_remaining_ms = 0u;
        st->dll_loaded = 0u;
        g_dll_unloads++;
        return 1u; /* FreeLibrary completed */
    }
    st->unload_remaining_ms -= delta_ms;
    return 0u;
}

WASM_EXPORT uint32_t tcpsvcs_service_abort(uint32_t idx, uint32_t error_code) {
    if (g_initialized == 0u) {
        return ERROR_NOT_READY;
    }
    if (idx >= TCPSVCS_SERVICE_COUNT) {
        return ERROR_SERVICE_DOES_NOT_EXIST;
    }
    abort_service_internal(idx, error_code);
    return ERROR_SUCCESS;
}

WASM_EXPORT uint32_t tcpsvcs_service_rpc_acquire(uint32_t idx) {
    TCPSVCS_SERVICE_STATE *st;
    if (g_initialized == 0u) {
        return ERROR_NOT_READY;
    }
    if (idx >= TCPSVCS_SERVICE_COUNT) {
        return ERROR_SERVICE_DOES_NOT_EXIST;
    }
    st = &g_services[idx];
    if (st->current_state != SERVICE_RUNNING && st->current_state != SERVICE_PAUSED) {
        return ERROR_SERVICE_NOT_ACTIVE;
    }
    if (st->rpc_held != 0u) {
        return RPC_S_OK;
    }
    st->rpc_held = 1u;
    return tcpsvcs_rpc_start_listen();
}

WASM_EXPORT uint32_t tcpsvcs_service_rpc_release(uint32_t idx) {
    TCPSVCS_SERVICE_STATE *st;
    if (g_initialized == 0u) {
        return ERROR_NOT_READY;
    }
    if (idx >= TCPSVCS_SERVICE_COUNT) {
        return ERROR_SERVICE_DOES_NOT_EXIST;
    }
    st = &g_services[idx];
    if (st->rpc_held == 0u) {
        return RPC_S_OK;
    }
    st->rpc_held = 0u;
    return tcpsvcs_rpc_stop_listen();
}

/* ------------------------------------------------------------------ */
/* Per-service & global getters                                       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t tcpsvcs_service_get_state(uint32_t idx) {
    return (idx < TCPSVCS_SERVICE_COUNT) ? g_services[idx].current_state : 0u;
}

WASM_EXPORT uint32_t tcpsvcs_service_get_type(uint32_t idx) {
    return (idx < TCPSVCS_SERVICE_COUNT) ? g_services[idx].service_type : 0u;
}

WASM_EXPORT uint32_t tcpsvcs_service_get_controls(uint32_t idx) {
    return (idx < TCPSVCS_SERVICE_COUNT) ? g_services[idx].controls_accepted : 0u;
}

WASM_EXPORT uint32_t tcpsvcs_service_get_exit_code(uint32_t idx) {
    return (idx < TCPSVCS_SERVICE_COUNT) ? g_services[idx].win32_exit_code : 0u;
}

WASM_EXPORT uint32_t tcpsvcs_service_get_dll_loaded(uint32_t idx) {
    return (idx < TCPSVCS_SERVICE_COUNT) ? g_services[idx].dll_loaded : 0u;
}

WASM_EXPORT uint32_t tcpsvcs_service_get_start_count(uint32_t idx) {
    return (idx < TCPSVCS_SERVICE_COUNT) ? g_services[idx].start_count : 0u;
}

WASM_EXPORT uint32_t tcpsvcs_service_get_stop_count(uint32_t idx) {
    return (idx < TCPSVCS_SERVICE_COUNT) ? g_services[idx].stop_count : 0u;
}

WASM_EXPORT uint32_t tcpsvcs_service_get_abort_count(uint32_t idx) {
    return (idx < TCPSVCS_SERVICE_COUNT) ? g_services[idx].abort_count : 0u;
}

WASM_EXPORT uint32_t tcpsvcs_service_get_rpc_held(uint32_t idx) {
    return (idx < TCPSVCS_SERVICE_COUNT) ? g_services[idx].rpc_held : 0u;
}

WASM_EXPORT uint32_t tcpsvcs_service_get_unload_remaining_ms(uint32_t idx) {
    return (idx < TCPSVCS_SERVICE_COUNT) ? g_services[idx].unload_remaining_ms : 0u;
}

WASM_EXPORT uint32_t tcpsvcs_service_get_last_argc(uint32_t idx) {
    return (idx < TCPSVCS_SERVICE_COUNT) ? g_services[idx].last_argc : 0u;
}

WASM_EXPORT uint32_t tcpsvcs_get_stat(uint32_t stat_id) {
    uint32_t i;
    uint32_t count;

    switch (stat_id) {
        case TCPSVCS_STAT_INITIALIZED:       return g_initialized;
        case TCPSVCS_STAT_DISPATCHER_ACTIVE: return g_dispatcher_active;
        case TCPSVCS_STAT_ERROR_MODE:        return g_error_mode;
        case TCPSVCS_STAT_RPC_REFCOUNT:      return g_rpc_num_listen_called;
        case TCPSVCS_STAT_RPC_LISTENING:     return g_rpc_listening;
        case TCPSVCS_STAT_RPC_START_CALLS:   return g_rpc_start_calls;
        case TCPSVCS_STAT_RPC_STOP_CALLS:    return g_rpc_stop_calls;
        case TCPSVCS_STAT_RPC_WAIT_CALLS:    return g_rpc_wait_calls;
        case TCPSVCS_STAT_CS_ENTERS:         return g_cs_enters;
        case TCPSVCS_STAT_CS_LEAVES:         return g_cs_leaves;
        case TCPSVCS_STAT_TOTAL_STARTS:      return g_total_starts;
        case TCPSVCS_STAT_TOTAL_STOPS:       return g_total_stops;
        case TCPSVCS_STAT_TOTAL_ABORTS:      return g_total_aborts;
        case TCPSVCS_STAT_TOTAL_CONTROLS:    return g_total_controls;
        case TCPSVCS_STAT_DUMMY_CTRL_REGS:   return g_dummy_ctrl_regs;
        case TCPSVCS_STAT_DLL_LOADS:         return g_dll_loads;
        case TCPSVCS_STAT_DLL_UNLOADS:       return g_dll_unloads;
        case TCPSVCS_STAT_ACTIVE_SERVICES:
            count = 0u;
            for (i = 0u; i < TCPSVCS_SERVICE_COUNT; i++) {
                if (g_services[i].current_state == SERVICE_RUNNING ||
                    g_services[i].current_state == SERVICE_PAUSED) {
                    count++;
                }
            }
            return count;
        case TCPSVCS_STAT_LOADED_DLLS:
            count = 0u;
            for (i = 0u; i < TCPSVCS_SERVICE_COUNT; i++) {
                if (g_services[i].dll_loaded != 0u) {
                    count++;
                }
            }
            return count;
        default:
            return 0u;
    }
}
