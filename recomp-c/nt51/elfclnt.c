/*
 * Standalone C->WASM port of the NT 5.1 Event Log RPC client library.
 *
 * Reference sources under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   base/eventlog/elfclnt/apistub.c
 *   base/eventlog/elfclnt/elfclntp.h
 *   base/eventlog/elfclnt/getconfg.c
 *   base/eventlog/elfclnt/rpcbind.c
 *   base/eventlog/elfcommn.h
 *   base/eventlog/elf.idl
 *   base/inc/svcsp.h
 *   public/sdk/inc/winnt.h
 *   public/sdk/inc/winbase.h
 *   public/sdk/inc/ntstatus.h
 */

#include <stdint.h>

/* NTSTATUS codes from public/sdk/inc/ntstatus.h */
#define STATUS_SUCCESS            ((uint32_t)0x00000000U)
#define STATUS_NO_MORE_ENTRIES    ((uint32_t)0x8000001AU)
#define STATUS_INVALID_HANDLE     ((uint32_t)0xC0000008U)
#define STATUS_INVALID_PARAMETER  ((uint32_t)0xC000000DU)
#define STATUS_END_OF_FILE        ((uint32_t)0xC0000011U)
#define STATUS_ACCESS_DENIED      ((uint32_t)0xC0000022U)
#define STATUS_BUFFER_TOO_SMALL   ((uint32_t)0xC0000023U)
#define STATUS_INVALID_LEVEL      ((uint32_t)0xC0000148U)

/* RPC status codes used by rpcbind.c */
#define RPC_S_OK                  ((uint32_t)0U)
#define RPC_S_INVALID_STRING_BINDING ((uint32_t)1700U)

/* Constants from base/eventlog/elfcommn.h */
#define ELF_MAX_LOG_MODULES               256U
#define ELF_VERSION_MAJOR                 0x0001U
#define ELF_VERSION_MINOR                 0x0001U

#define ELF_LOG_HANDLE_INVALID_FOR_READ   0x0001U
#define ELF_LOG_HANDLE_BACKUP_LOG         0x0002U
#define ELF_LOG_HANDLE_REMOTE_HANDLE      0x0004U
#define ELF_LOG_HANDLE_LAST_READ_FORWARD  0x0008U
#define ELF_LOG_HANDLE_GENERATE_ON_CLOSE  0x0010U

/* Read flags from public/sdk/inc/winnt.h:8100-8103 */
#define EVENTLOG_SEQUENTIAL_READ          0x0001U
#define EVENTLOG_SEEK_READ                0x0002U
#define EVENTLOG_FORWARDS_READ            0x0004U
#define EVENTLOG_BACKWARDS_READ           0x0008U

/* Event types from public/sdk/inc/winnt.h:8108-8113 */
#define EVENTLOG_SUCCESS                  0x0000U
#define EVENTLOG_ERROR_TYPE               0x0001U
#define EVENTLOG_WARNING_TYPE             0x0002U
#define EVENTLOG_INFORMATION_TYPE         0x0004U
#define EVENTLOG_AUDIT_SUCCESS            0x0008U
#define EVENTLOG_AUDIT_FAILURE            0x0010U

/* Paired event flags from public/sdk/inc/winnt.h:8120-8124 */
#define EVENTLOG_START_PAIRED_EVENT       0x0001U
#define EVENTLOG_END_PAIRED_EVENT         0x0002U
#define EVENTLOG_END_ALL_PAIRED_EVENTS    0x0004U
#define EVENTLOG_PAIRED_EVENT_ACTIVE      0x0008U
#define EVENTLOG_PAIRED_EVENT_INACTIVE    0x0010U

/* Log info level from public/sdk/inc/winbase.h:6987 */
#define EVENTLOG_FULL_INFO                0U

/* Computer name max length from public/sdk/inc/winbase.h:8697 */
#define ELF_MAX_COMPUTERNAME_LENGTH       15U

/* EVENTLOGRECORD fixed header size from public/sdk/inc/winnt.h:8135 */
#define ELF_RECORD_HEADER_SIZE            56U
#define ELF_RECORD_TRAILING_LENGTH_SIZE   4U
#define ELF_RECORD_MIN_SIZE               (ELF_RECORD_HEADER_SIZE + ELF_RECORD_TRAILING_LENGTH_SIZE)

/* Static table limits (freestanding, no heap) */
#define ELF_MAX_CLIENT_HANDLES            16U
#define ELF_MAX_BINDINGS                  16U
#define ELF_LOG_SLOT_SYSTEM               0U
#define ELF_LOG_SLOT_APPLICATION          1U
#define ELF_LOG_SLOT_SECURITY             2U
#define ELF_LOG_SLOT_BACKUP               3U
#define ELF_LOG_SLOT_COUNT                4U
#define ELF_MAX_RECORDS_PER_LOG           32U
#define ELF_LOG_BUFFER_SIZE               8192U
#define ELF_SCRATCH_SIZE                  4096U

/* RPC endpoint constants from base/inc/svcsp.h:53-54 and rpcbind.c:32 */
static const char k_lrpc_protocol[] = "ncalrpc";
static const char k_lrpc_port[] = "ntsvcs";
static const char k_np_protocol[] = "ncacn_np";
static const char k_service_endpoint[] = "\\pipe\\EVENTLOG";
static const char k_interface_uuid[] = "82273FDC-E32A-18C3-3F78-827929DC23EA";

/* Default log module names from base/eventlog/elfcommn.h:34-36 */
static const char k_mod_system[] = "System";
static const char k_mod_application[] = "Application";
static const char k_mod_security[] = "Security";
static const char k_default_computer[] = "VIBEOS";

typedef struct {
    uint32_t in_use;
    uint32_t is_local;
    uint32_t handle_id;
} ElfBinding;

typedef struct {
    uint32_t in_use;
    uint32_t handle_id;
    uint32_t flags;
    uint32_t log_slot;
    uint32_t seek_record_pos;
    uint32_t major_version;
    uint32_t minor_version;
    uint32_t binding_handle;
    uint32_t is_registered_source;
} ElfClientHandle;

typedef struct {
    uint32_t next_record_num;
    uint32_t record_count;
    uint32_t oldest_record_num;
    uint32_t is_full;
    uint32_t offsets[ELF_MAX_RECORDS_PER_LOG];
    uint32_t lengths[ELF_MAX_RECORDS_PER_LOG];
    uint32_t record_nums[ELF_MAX_RECORDS_PER_LOG];
    uint32_t write_pos;
    uint8_t data[ELF_LOG_BUFFER_SIZE];
} ElfLogStore;

static ElfBinding g_bindings[ELF_MAX_BINDINGS];
static ElfClientHandle g_handles[ELF_MAX_CLIENT_HANDLES];
static ElfLogStore g_logs[ELF_LOG_SLOT_COUNT];
static uint32_t g_next_binding_id = 1U;
static uint32_t g_next_handle_id = 1U;
static uint8_t g_computer_name[ELF_MAX_COMPUTERNAME_LENGTH + 1U];
static uint32_t g_computer_name_len = 0U;
static uint32_t g_initialized = 0U;
static uint8_t g_scratch[ELF_SCRATCH_SIZE];

/* Static byte loops (avoid compiler-emitted memcpy/memset) */
static void byte_zero(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0U; i < n; i++) {
        dst[i] = 0U;
    }
}

static void byte_copy(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0U; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0U;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint8_t ascii_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32U);
    }
    return c;
}

static uint32_t ascii_ieq(const uint8_t *a, uint32_t a_len, const char *b) {
    uint32_t b_len = cstr_len(b);
    uint32_t i;
    if (a_len != b_len) {
        return 0U;
    }
    for (i = 0U; i < a_len; i++) {
        if (ascii_lower(a[i]) != ascii_lower((uint8_t)b[i])) {
            return 0U;
        }
    }
    return 1U;
}

static uint32_t is_local_server(const uint8_t *server, uint32_t server_len) {
    if (server == (const uint8_t *)0 || server_len == 0U) {
        return 1U;
    }
    /* Match rpcbind.c: wcscmp(ServerName, L"\\\\.") == 0 */
    if (server_len == 3U && server[0] == (uint8_t)'\\' &&
        server[1] == (uint8_t)'\\' && server[2] == (uint8_t)'.') {
        return 1U;
    }
    return 0U;
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static uint32_t read_le16(const uint8_t *p) {
    return ((uint32_t)p[0]) | (((uint32_t)p[1]) << 8);
}

static uint32_t read_le32(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           (((uint32_t)p[1]) << 8) |
           (((uint32_t)p[2]) << 16) |
           (((uint32_t)p[3]) << 24);
}

static uint32_t align4(uint32_t v) {
    return (v + 3U) & ~3U;
}

static void reset_log_store(ElfLogStore *log) {
    uint32_t i;
    log->next_record_num = 1U;
    log->record_count = 0U;
    log->oldest_record_num = 0U;
    log->is_full = 0U;
    log->write_pos = 0U;
    for (i = 0U; i < ELF_MAX_RECORDS_PER_LOG; i++) {
        log->offsets[i] = 0U;
        log->lengths[i] = 0U;
        log->record_nums[i] = 0U;
    }
    byte_zero(log->data, ELF_LOG_BUFFER_SIZE);
}

__attribute__((export_name("elfclnt_reset")))
void elfclnt_reset(void) {
    uint32_t i;
    uint32_t def_len = cstr_len(k_default_computer);
    for (i = 0U; i < ELF_MAX_BINDINGS; i++) {
        g_bindings[i].in_use = 0U;
        g_bindings[i].is_local = 0U;
        g_bindings[i].handle_id = 0U;
    }
    for (i = 0U; i < ELF_MAX_CLIENT_HANDLES; i++) {
        g_handles[i].in_use = 0U;
        g_handles[i].handle_id = 0U;
        g_handles[i].flags = 0U;
        g_handles[i].log_slot = 0U;
        g_handles[i].seek_record_pos = 0U;
        g_handles[i].major_version = 0U;
        g_handles[i].minor_version = 0U;
        g_handles[i].binding_handle = 0U;
        g_handles[i].is_registered_source = 0U;
    }
    for (i = 0U; i < ELF_LOG_SLOT_COUNT; i++) {
        reset_log_store(&g_logs[i]);
    }
    g_next_binding_id = 1U;
    g_next_handle_id = 1U;
    byte_zero(g_computer_name, ELF_MAX_COMPUTERNAME_LENGTH + 1U);
    if (def_len > ELF_MAX_COMPUTERNAME_LENGTH) {
        def_len = ELF_MAX_COMPUTERNAME_LENGTH;
    }
    byte_copy(g_computer_name, (const uint8_t *)k_default_computer, def_len);
    g_computer_name_len = def_len;
    byte_zero(g_scratch, ELF_SCRATCH_SIZE);
    g_initialized = 1U;
}

static void ensure_init(void) {
    if (!g_initialized) {
        elfclnt_reset();
    }
}

__attribute__((export_name("elfclnt_scratch_ptr")))
uint32_t elfclnt_scratch_ptr(void) {
    ensure_init();
    return (uint32_t)(uintptr_t)g_scratch;
}

__attribute__((export_name("elfclnt_scratch_size")))
uint32_t elfclnt_scratch_size(void) {
    return ELF_SCRATCH_SIZE;
}

/* Version and limits from base/eventlog/elfcommn.h */
__attribute__((export_name("elfclnt_get_version")))
uint32_t elfclnt_get_version(void) {
    return (ELF_VERSION_MAJOR << 16) | ELF_VERSION_MINOR;
}

__attribute__((export_name("elfclnt_get_max_log_modules")))
uint32_t elfclnt_get_max_log_modules(void) {
    return ELF_MAX_LOG_MODULES;
}

__attribute__((export_name("elfclnt_record_header_size")))
uint32_t elfclnt_record_header_size(void) {
    return ELF_RECORD_HEADER_SIZE;
}

__attribute__((export_name("elfclnt_get_interface_uuid")))
uint32_t elfclnt_get_interface_uuid(uint32_t out_ptr, uint32_t out_cap) {
    uint32_t len = cstr_len(k_interface_uuid);
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0 || out_cap < len) {
        return 0U;
    }
    byte_copy(out, (const uint8_t *)k_interface_uuid, len);
    if (out_cap > len) {
        out[len] = 0U;
    }
    return len;
}

__attribute__((export_name("elfclnt_get_default_module_name")))
uint32_t elfclnt_get_default_module_name(uint32_t index, uint32_t out_ptr, uint32_t out_cap) {
    const char *name = (const char *)0;
    uint32_t len;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (index == ELF_LOG_SLOT_SYSTEM) {
        name = k_mod_system;
    } else if (index == ELF_LOG_SLOT_APPLICATION) {
        name = k_mod_application;
    } else if (index == ELF_LOG_SLOT_SECURITY) {
        name = k_mod_security;
    } else {
        return 0U;
    }
    len = cstr_len(name);
    if (out == (uint8_t *)0 || out_cap < len) {
        return 0U;
    }
    byte_copy(out, (const uint8_t *)name, len);
    if (out_cap > len) {
        out[len] = 0U;
    }
    return len;
}

/* Computer name cache from base/eventlog/elfclnt/getconfg.c and apistub.c */
__attribute__((export_name("elfclnt_set_computer_name_a")))
uint32_t elfclnt_set_computer_name_a(uint32_t name_ptr, uint32_t name_len) {
    const uint8_t *src = (const uint8_t *)(uintptr_t)name_ptr;
    ensure_init();
    if (src == (const uint8_t *)0 || name_len == 0U || name_len > ELF_MAX_COMPUTERNAME_LENGTH) {
        return STATUS_INVALID_PARAMETER;
    }
    byte_zero(g_computer_name, ELF_MAX_COMPUTERNAME_LENGTH + 1U);
    byte_copy(g_computer_name, src, name_len);
    g_computer_name_len = name_len;
    return STATUS_SUCCESS;
}

__attribute__((export_name("elfclnt_get_computer_name_a")))
uint32_t elfclnt_get_computer_name_a(uint32_t out_ptr, uint32_t out_cap) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    ensure_init();
    if (out == (uint8_t *)0 || out_cap < g_computer_name_len) {
        return 0U;
    }
    byte_copy(out, g_computer_name, g_computer_name_len);
    if (out_cap > g_computer_name_len) {
        out[g_computer_name_len] = 0U;
    }
    return g_computer_name_len;
}

__attribute__((export_name("elfclnt_is_security_log")))
uint32_t elfclnt_is_security_log(uint32_t name_ptr, uint32_t name_len) {
    const uint8_t *name = (const uint8_t *)(uintptr_t)name_ptr;
    if (name == (const uint8_t *)0 || name_len == 0U) {
        return 0U;
    }
    return ascii_ieq(name, name_len, k_mod_security);
}

/* Validation rules from base/eventlog/elfclnt/apistub.c:969-979, 1623-1635 */
__attribute__((export_name("elfclnt_validate_read_flags")))
uint32_t elfclnt_validate_read_flags(uint32_t read_flags) {
    uint32_t mode = read_flags & (EVENTLOG_SEQUENTIAL_READ | EVENTLOG_SEEK_READ);
    uint32_t dir = read_flags & (EVENTLOG_FORWARDS_READ | EVENTLOG_BACKWARDS_READ);
    if (mode == 0U || mode == (EVENTLOG_SEQUENTIAL_READ | EVENTLOG_SEEK_READ)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (dir == 0U || dir == (EVENTLOG_FORWARDS_READ | EVENTLOG_BACKWARDS_READ)) {
        return STATUS_INVALID_PARAMETER;
    }
    return STATUS_SUCCESS;
}

__attribute__((export_name("elfclnt_validate_event_type")))
uint32_t elfclnt_validate_event_type(uint32_t event_type) {
    if (event_type == EVENTLOG_SUCCESS ||
        event_type == EVENTLOG_ERROR_TYPE ||
        event_type == EVENTLOG_WARNING_TYPE ||
        event_type == EVENTLOG_INFORMATION_TYPE ||
        event_type == EVENTLOG_AUDIT_SUCCESS ||
        event_type == EVENTLOG_AUDIT_FAILURE) {
        return STATUS_SUCCESS;
    }
    return STATUS_INVALID_PARAMETER;
}

/* Matches ElfGetLogInformation in apistub.c:327-354 */
__attribute__((export_name("elfclnt_validate_info_level")))
uint32_t elfclnt_validate_info_level(uint32_t info_level) {
    if (info_level == EVENTLOG_FULL_INFO) {
        return STATUS_SUCCESS;
    }
    return STATUS_INVALID_LEVEL;
}

/* RPC binding string formatting/parsing from base/eventlog/elfclnt/rpcbind.c */
static uint32_t append_bytes(uint8_t *dst, uint32_t cap, uint32_t pos, const uint8_t *src, uint32_t n) {
    if (pos > cap || n > (cap - pos)) {
        return 0xFFFFFFFFU;
    }
    byte_copy(dst + pos, src, n);
    return pos + n;
}

static uint32_t append_cstr(uint8_t *dst, uint32_t cap, uint32_t pos, const char *s) {
    return append_bytes(dst, cap, pos, (const uint8_t *)s, cstr_len(s));
}

__attribute__((export_name("elfclnt_format_binding")))
uint32_t elfclnt_format_binding(uint32_t server_ptr, uint32_t server_len, uint32_t out_ptr, uint32_t out_cap) {
    const uint8_t *server = (const uint8_t *)(uintptr_t)server_ptr;
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    uint32_t pos = 0U;
    if (out == (uint8_t *)0 || out_cap == 0U) {
        return 0U;
    }
    if (is_local_server(server, server_len)) {
        /* Local services use LRPC: "ncalrpc:[ntsvcs]" (rpcbind.c:72-77) */
        pos = append_cstr(out, out_cap, pos, k_lrpc_protocol);
        if (pos == 0xFFFFFFFFU) {
            return 0U;
        }
        pos = append_cstr(out, out_cap, pos, ":[");
        if (pos == 0xFFFFFFFFU) {
            return 0U;
        }
        pos = append_cstr(out, out_cap, pos, k_lrpc_port);
        if (pos == 0xFFFFFFFFU) {
            return 0U;
        }
        pos = append_cstr(out, out_cap, pos, "]");
        if (pos == 0xFFFFFFFFU) {
            return 0U;
        }
    } else {
        /* Remote binding over named pipe: "ncacn_np:<server>[\pipe\EVENTLOG]" */
        pos = append_cstr(out, out_cap, pos, k_np_protocol);
        if (pos == 0xFFFFFFFFU) {
            return 0U;
        }
        pos = append_cstr(out, out_cap, pos, ":");
        if (pos == 0xFFFFFFFFU) {
            return 0U;
        }
        pos = append_bytes(out, out_cap, pos, server, server_len);
        if (pos == 0xFFFFFFFFU) {
            return 0U;
        }
        pos = append_cstr(out, out_cap, pos, "[");
        if (pos == 0xFFFFFFFFU) {
            return 0U;
        }
        pos = append_cstr(out, out_cap, pos, k_service_endpoint);
        if (pos == 0xFFFFFFFFU) {
            return 0U;
        }
        pos = append_cstr(out, out_cap, pos, "]");
        if (pos == 0xFFFFFFFFU) {
            return 0U;
        }
    }
    if (pos < out_cap) {
        out[pos] = 0U;
    }
    return pos;
}

__attribute__((export_name("elfclnt_parse_binding")))
uint32_t elfclnt_parse_binding(
    uint32_t binding_ptr,
    uint32_t binding_len,
    uint32_t out_is_local_ptr,
    uint32_t out_server_ptr,
    uint32_t out_server_cap,
    uint32_t out_endpoint_ptr,
    uint32_t out_endpoint_cap
) {
    const uint8_t *b = (const uint8_t *)(uintptr_t)binding_ptr;
    uint32_t *out_is_local = (uint32_t *)(uintptr_t)out_is_local_ptr;
    uint8_t *out_server = (uint8_t *)(uintptr_t)out_server_ptr;
    uint8_t *out_endpoint = (uint8_t *)(uintptr_t)out_endpoint_ptr;
    uint32_t colon = 0xFFFFFFFFU;
    uint32_t lbrack = 0xFFFFFFFFU;
    uint32_t rbrack = 0xFFFFFFFFU;
    uint32_t i;
    uint32_t is_local = 0U;
    uint32_t srv_len;
    uint32_t ep_len;

    if (b == (const uint8_t *)0 || binding_len == 0U) {
        return RPC_S_INVALID_STRING_BINDING;
    }
    for (i = 0U; i < binding_len; i++) {
        if (b[i] == (uint8_t)':' && colon == 0xFFFFFFFFU) {
            colon = i;
        } else if (b[i] == (uint8_t)'[' && lbrack == 0xFFFFFFFFU) {
            lbrack = i;
        } else if (b[i] == (uint8_t)']') {
            rbrack = i;
        }
    }
    if (colon == 0xFFFFFFFFU || lbrack == 0xFFFFFFFFU || rbrack == 0xFFFFFFFFU ||
        colon >= lbrack || lbrack >= rbrack || rbrack + 1U != binding_len) {
        return RPC_S_INVALID_STRING_BINDING;
    }

    if (ascii_ieq(b, colon, k_lrpc_protocol)) {
        is_local = 1U;
    } else if (ascii_ieq(b, colon, k_np_protocol)) {
        is_local = 0U;
    } else {
        return RPC_S_INVALID_STRING_BINDING;
    }

    srv_len = lbrack - (colon + 1U);
    ep_len = rbrack - (lbrack + 1U);
    if (ep_len == 0U) {
        return RPC_S_INVALID_STRING_BINDING;
    }
    if (out_server != (uint8_t *)0) {
        if (srv_len > out_server_cap) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        if (srv_len > 0U) {
            byte_copy(out_server, b + colon + 1U, srv_len);
        }
        if (out_server_cap > srv_len) {
            out_server[srv_len] = 0U;
        }
    }
    if (out_endpoint != (uint8_t *)0) {
        if (ep_len > out_endpoint_cap) {
            return STATUS_BUFFER_TOO_SMALL;
        }
        byte_copy(out_endpoint, b + lbrack + 1U, ep_len);
        if (out_endpoint_cap > ep_len) {
            out_endpoint[ep_len] = 0U;
        }
    }
    if (out_is_local != (uint32_t *)0) {
        *out_is_local = is_local;
    }
    return RPC_S_OK;
}

__attribute__((export_name("elfclnt_bind")))
uint32_t elfclnt_bind(uint32_t server_ptr, uint32_t server_len, uint32_t out_is_local_ptr) {
    const uint8_t *server = (const uint8_t *)(uintptr_t)server_ptr;
    uint32_t *out_is_local = (uint32_t *)(uintptr_t)out_is_local_ptr;
    uint32_t i;
    uint32_t local;
    ensure_init();
    local = is_local_server(server, server_len);
    for (i = 0U; i < ELF_MAX_BINDINGS; i++) {
        if (!g_bindings[i].in_use) {
            uint32_t id = g_next_binding_id++;
            if (g_next_binding_id == 0U) {
                g_next_binding_id = 1U;
            }
            g_bindings[i].in_use = 1U;
            g_bindings[i].is_local = local;
            g_bindings[i].handle_id = id;
            if (out_is_local != (uint32_t *)0) {
                *out_is_local = local;
            }
            return id;
        }
    }
    return 0U;
}

__attribute__((export_name("elfclnt_unbind")))
uint32_t elfclnt_unbind(uint32_t binding_handle) {
    uint32_t i;
    ensure_init();
    if (binding_handle == 0U) {
        return STATUS_INVALID_HANDLE;
    }
    for (i = 0U; i < ELF_MAX_BINDINGS; i++) {
        if (g_bindings[i].in_use && g_bindings[i].handle_id == binding_handle) {
            g_bindings[i].in_use = 0U;
            g_bindings[i].is_local = 0U;
            g_bindings[i].handle_id = 0U;
            return STATUS_SUCCESS;
        }
    }
    return STATUS_INVALID_HANDLE;
}

/* EVENTLOGRECORD header serialization & validation (winnt.h:8135) */
__attribute__((export_name("elfclnt_serialize_record_header")))
uint32_t elfclnt_serialize_record_header(
    uint32_t out_ptr,
    uint32_t out_cap,
    uint32_t total_length,
    uint32_t record_number,
    uint32_t time_generated,
    uint32_t time_written,
    uint32_t event_id,
    uint32_t event_type,
    uint32_t num_strings,
    uint32_t event_category,
    uint32_t reserved_flags,
    uint32_t closing_record_number,
    uint32_t string_offset,
    uint32_t user_sid_length,
    uint32_t user_sid_offset,
    uint32_t data_length,
    uint32_t data_offset
) {
    uint8_t *out = (uint8_t *)(uintptr_t)out_ptr;
    if (out == (uint8_t *)0 || out_cap < ELF_RECORD_HEADER_SIZE) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    if (total_length < ELF_RECORD_MIN_SIZE || (total_length & 3U) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    if (elfclnt_validate_event_type(event_type) != STATUS_SUCCESS) {
        return STATUS_INVALID_PARAMETER;
    }
    write_le32(out + 0, total_length);          /* Length */
    write_le32(out + 4, 0x654C664CU);           /* Reserved ("LfLe") */
    write_le32(out + 8, record_number);         /* RecordNumber */
    write_le32(out + 12, time_generated);       /* TimeGenerated */
    write_le32(out + 16, time_written);         /* TimeWritten */
    write_le32(out + 20, event_id);             /* EventID */
    write_le16(out + 24, event_type);           /* EventType */
    write_le16(out + 26, num_strings);          /* NumStrings */
    write_le16(out + 28, event_category);       /* EventCategory */
    write_le16(out + 30, reserved_flags);       /* ReservedFlags */
    write_le32(out + 32, closing_record_number);/* ClosingRecordNumber */
    write_le32(out + 36, string_offset);        /* StringOffset */
    write_le32(out + 40, user_sid_length);      /* UserSidLength */
    write_le32(out + 44, user_sid_offset);      /* UserSidOffset */
    write_le32(out + 48, data_length);          /* DataLength */
    write_le32(out + 52, data_offset);          /* DataOffset */
    if (out_cap >= total_length) {
        write_le32(out + (total_length - 4U), total_length);
    }
    return STATUS_SUCCESS;
}

__attribute__((export_name("elfclnt_validate_record")))
uint32_t elfclnt_validate_record(uint32_t buf_ptr, uint32_t buf_len) {
    const uint8_t *buf = (const uint8_t *)(uintptr_t)buf_ptr;
    uint32_t length;
    uint32_t trailing_length;
    uint32_t event_type;
    uint32_t str_offset;
    uint32_t sid_len;
    uint32_t sid_offset;
    uint32_t data_len;
    uint32_t data_offset;
    uint32_t limit;

    if (buf == (const uint8_t *)0 || buf_len < ELF_RECORD_MIN_SIZE) {
        return STATUS_INVALID_PARAMETER;
    }
    length = read_le32(buf + 0);
    if (length < ELF_RECORD_MIN_SIZE || length > buf_len || (length & 3U) != 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    limit = length - ELF_RECORD_TRAILING_LENGTH_SIZE;
    trailing_length = read_le32(buf + limit);
    if (trailing_length != length) {
        return STATUS_INVALID_PARAMETER;
    }
    event_type = read_le16(buf + 24);
    if (elfclnt_validate_event_type(event_type) != STATUS_SUCCESS) {
        return STATUS_INVALID_PARAMETER;
    }
    str_offset = read_le32(buf + 36);
    sid_len = read_le32(buf + 40);
    sid_offset = read_le32(buf + 44);
    data_len = read_le32(buf + 48);
    data_offset = read_le32(buf + 52);

    if (str_offset < ELF_RECORD_HEADER_SIZE || str_offset > limit) {
        return STATUS_INVALID_PARAMETER;
    }
    if (sid_offset > limit || sid_len > (limit - sid_offset)) {
        return STATUS_INVALID_PARAMETER;
    }
    if (data_offset > limit || data_len > (limit - data_offset)) {
        return STATUS_INVALID_PARAMETER;
    }
    return STATUS_SUCCESS;
}

static uint32_t resolve_log_slot(const uint8_t *name, uint32_t name_len) {
    if (ascii_ieq(name, name_len, k_mod_system)) {
        return ELF_LOG_SLOT_SYSTEM;
    }
    if (ascii_ieq(name, name_len, k_mod_security)) {
        return ELF_LOG_SLOT_SECURITY;
    }
    /* Per apistub.c ElfOpenEventLogA, default fallback module is Application */
    return ELF_LOG_SLOT_APPLICATION;
}

static ElfClientHandle *find_handle(uint32_t handle_id) {
    uint32_t i;
    if (handle_id == 0U) {
        return (ElfClientHandle *)0;
    }
    for (i = 0U; i < ELF_MAX_CLIENT_HANDLES; i++) {
        if (g_handles[i].in_use && g_handles[i].handle_id == handle_id) {
            return &g_handles[i];
        }
    }
    return (ElfClientHandle *)0;
}

static uint32_t alloc_handle(
    uint32_t server_ptr,
    uint32_t server_len,
    uint32_t log_slot,
    uint32_t flags,
    uint32_t is_registered_source,
    uint32_t out_handle_ptr
) {
    uint32_t *out_handle = (uint32_t *)(uintptr_t)out_handle_ptr;
    uint32_t is_local = 1U;
    uint32_t binding;
    uint32_t i;
    ensure_init();
    if (out_handle == (uint32_t *)0) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_handle = 0U;
    binding = elfclnt_bind(server_ptr, server_len, (uint32_t)(uintptr_t)&is_local);
    if (binding == 0U) {
        return STATUS_NO_MORE_ENTRIES;
    }
    if (!is_local) {
        flags |= ELF_LOG_HANDLE_REMOTE_HANDLE;
    }
    for (i = 0U; i < ELF_MAX_CLIENT_HANDLES; i++) {
        if (!g_handles[i].in_use) {
            uint32_t id = g_next_handle_id++;
            if (g_next_handle_id == 0U) {
                g_next_handle_id = 1U;
            }
            g_handles[i].in_use = 1U;
            g_handles[i].handle_id = id;
            g_handles[i].flags = flags;
            g_handles[i].log_slot = log_slot;
            g_handles[i].seek_record_pos = 0U;
            g_handles[i].major_version = ELF_VERSION_MAJOR;
            g_handles[i].minor_version = ELF_VERSION_MINOR;
            g_handles[i].binding_handle = binding;
            g_handles[i].is_registered_source = is_registered_source;
            *out_handle = id;
            return STATUS_SUCCESS;
        }
    }
    (void)elfclnt_unbind(binding);
    return STATUS_NO_MORE_ENTRIES;
}

__attribute__((export_name("elfclnt_open_event_log")))
uint32_t elfclnt_open_event_log(
    uint32_t server_ptr,
    uint32_t server_len,
    uint32_t log_name_ptr,
    uint32_t log_name_len,
    uint32_t out_handle_ptr
) {
    const uint8_t *log_name = (const uint8_t *)(uintptr_t)log_name_ptr;
    uint32_t slot;
    uint32_t flags = 0U;
    if (out_handle_ptr == 0U || log_name == (const uint8_t *)0 || log_name_len == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    slot = resolve_log_slot(log_name, log_name_len);
    if (slot == ELF_LOG_SLOT_SECURITY) {
        /* Mirrors elfcommn.h ELF_LOG_HANDLE_GENERATE_ON_CLOSE semantics */
        flags |= ELF_LOG_HANDLE_GENERATE_ON_CLOSE;
    }
    return alloc_handle(server_ptr, server_len, slot, flags, 0U, out_handle_ptr);
}

__attribute__((export_name("elfclnt_register_event_source")))
uint32_t elfclnt_register_event_source(
    uint32_t server_ptr,
    uint32_t server_len,
    uint32_t module_name_ptr,
    uint32_t module_name_len,
    uint32_t out_handle_ptr
) {
    const uint8_t *mod_name = (const uint8_t *)(uintptr_t)module_name_ptr;
    uint32_t slot;
    if (out_handle_ptr == 0U || mod_name == (const uint8_t *)0 || module_name_len == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    slot = resolve_log_slot(mod_name, module_name_len);
    return alloc_handle(server_ptr, server_len, slot, 0U, 1U, out_handle_ptr);
}

__attribute__((export_name("elfclnt_open_backup_event_log")))
uint32_t elfclnt_open_backup_event_log(
    uint32_t server_ptr,
    uint32_t server_len,
    uint32_t file_name_ptr,
    uint32_t file_name_len,
    uint32_t out_handle_ptr
) {
    const uint8_t *file_name = (const uint8_t *)(uintptr_t)file_name_ptr;
    if (out_handle_ptr == 0U || file_name == (const uint8_t *)0 || file_name_len == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    return alloc_handle(
        server_ptr,
        server_len,
        ELF_LOG_SLOT_BACKUP,
        ELF_LOG_HANDLE_BACKUP_LOG,
        0U,
        out_handle_ptr
    );
}

static uint32_t close_handle_internal(uint32_t handle_id, uint32_t require_registered) {
    ElfClientHandle *h;
    ensure_init();
    h = find_handle(handle_id);
    if (h == (ElfClientHandle *)0) {
        return STATUS_INVALID_HANDLE;
    }
    if (require_registered && !h->is_registered_source) {
        return STATUS_INVALID_HANDLE;
    }
    if (h->binding_handle != 0U) {
        (void)elfclnt_unbind(h->binding_handle);
    }
    h->in_use = 0U;
    h->handle_id = 0U;
    h->flags = 0U;
    h->log_slot = 0U;
    h->seek_record_pos = 0U;
    h->major_version = 0U;
    h->minor_version = 0U;
    h->binding_handle = 0U;
    h->is_registered_source = 0U;
    return STATUS_SUCCESS;
}

__attribute__((export_name("elfclnt_close_event_log")))
uint32_t elfclnt_close_event_log(uint32_t handle_id) {
    return close_handle_internal(handle_id, 0U);
}

__attribute__((export_name("elfclnt_deregister_event_source")))
uint32_t elfclnt_deregister_event_source(uint32_t handle_id) {
    return close_handle_internal(handle_id, 1U);
}

__attribute__((export_name("elfclnt_get_handle_flags")))
uint32_t elfclnt_get_handle_flags(uint32_t handle_id) {
    ElfClientHandle *h;
    ensure_init();
    h = find_handle(handle_id);
    if (h == (ElfClientHandle *)0) {
        return 0xFFFFFFFFU;
    }
    return h->flags;
}

static void copy_log_store(ElfLogStore *dst, const ElfLogStore *src) {
    uint32_t i;
    dst->next_record_num = src->next_record_num;
    dst->record_count = src->record_count;
    dst->oldest_record_num = src->oldest_record_num;
    dst->is_full = src->is_full;
    dst->write_pos = src->write_pos;
    for (i = 0U; i < ELF_MAX_RECORDS_PER_LOG; i++) {
        dst->offsets[i] = src->offsets[i];
        dst->lengths[i] = src->lengths[i];
        dst->record_nums[i] = src->record_nums[i];
    }
    if (src->write_pos > 0U) {
        byte_copy(dst->data, src->data, src->write_pos);
    }
}

static void mark_handles_invalid_for_slot(uint32_t slot) {
    uint32_t i;
    for (i = 0U; i < ELF_MAX_CLIENT_HANDLES; i++) {
        if (g_handles[i].in_use && g_handles[i].log_slot == slot) {
            g_handles[i].flags |= ELF_LOG_HANDLE_INVALID_FOR_READ;
            g_handles[i].seek_record_pos = 0U;
        }
    }
}

__attribute__((export_name("elfclnt_backup_event_log")))
uint32_t elfclnt_backup_event_log(uint32_t handle_id, uint32_t backup_name_ptr, uint32_t backup_name_len) {
    const uint8_t *backup_name = (const uint8_t *)(uintptr_t)backup_name_ptr;
    ElfClientHandle *h;
    ensure_init();
    if (backup_name == (const uint8_t *)0 || backup_name_len == 0U) {
        return STATUS_INVALID_PARAMETER;
    }
    h = find_handle(handle_id);
    if (h == (ElfClientHandle *)0) {
        return STATUS_INVALID_HANDLE;
    }
    if (h->flags & ELF_LOG_HANDLE_BACKUP_LOG) {
        return STATUS_ACCESS_DENIED;
    }
    copy_log_store(&g_logs[ELF_LOG_SLOT_BACKUP], &g_logs[h->log_slot]);
    return STATUS_SUCCESS;
}

__attribute__((export_name("elfclnt_clear_event_log")))
uint32_t elfclnt_clear_event_log(uint32_t handle_id, uint32_t backup_name_ptr, uint32_t backup_name_len) {
    const uint8_t *backup_name = (const uint8_t *)(uintptr_t)backup_name_ptr;
    ElfClientHandle *h;
    ensure_init();
    h = find_handle(handle_id);
    if (h == (ElfClientHandle *)0) {
        return STATUS_INVALID_HANDLE;
    }
    if (h->flags & ELF_LOG_HANDLE_BACKUP_LOG) {
        return STATUS_ACCESS_DENIED;
    }
    if (backup_name != (const uint8_t *)0 && backup_name_len > 0U) {
        copy_log_store(&g_logs[ELF_LOG_SLOT_BACKUP], &g_logs[h->log_slot]);
    }
    reset_log_store(&g_logs[h->log_slot]);
    mark_handles_invalid_for_slot(h->log_slot);
    return STATUS_SUCCESS;
}

__attribute__((export_name("elfclnt_get_num_records")))
uint32_t elfclnt_get_num_records(uint32_t handle_id, uint32_t out_count_ptr) {
    uint32_t *out_count = (uint32_t *)(uintptr_t)out_count_ptr;
    ElfClientHandle *h;
    ensure_init();
    if (out_count == (uint32_t *)0) {
        return STATUS_INVALID_PARAMETER;
    }
    h = find_handle(handle_id);
    if (h == (ElfClientHandle *)0) {
        return STATUS_INVALID_HANDLE;
    }
    *out_count = g_logs[h->log_slot].record_count;
    return STATUS_SUCCESS;
}

__attribute__((export_name("elfclnt_get_oldest_record")))
uint32_t elfclnt_get_oldest_record(uint32_t handle_id, uint32_t out_oldest_ptr) {
    uint32_t *out_oldest = (uint32_t *)(uintptr_t)out_oldest_ptr;
    ElfClientHandle *h;
    ensure_init();
    if (out_oldest == (uint32_t *)0) {
        return STATUS_INVALID_PARAMETER;
    }
    h = find_handle(handle_id);
    if (h == (ElfClientHandle *)0) {
        return STATUS_INVALID_HANDLE;
    }
    *out_oldest = g_logs[h->log_slot].oldest_record_num;
    return STATUS_SUCCESS;
}

__attribute__((export_name("elfclnt_get_log_information")))
uint32_t elfclnt_get_log_information(uint32_t handle_id, uint32_t info_level, uint32_t out_full_ptr) {
    uint32_t *out_full = (uint32_t *)(uintptr_t)out_full_ptr;
    ElfClientHandle *h;
    uint32_t st;
    ensure_init();
    st = elfclnt_validate_info_level(info_level);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    if (out_full == (uint32_t *)0) {
        return STATUS_INVALID_PARAMETER;
    }
    h = find_handle(handle_id);
    if (h == (ElfClientHandle *)0) {
        return STATUS_INVALID_HANDLE;
    }
    *out_full = g_logs[h->log_slot].is_full;
    return STATUS_SUCCESS;
}

__attribute__((export_name("elfclnt_report_event")))
uint32_t elfclnt_report_event(
    uint32_t handle_id,
    uint32_t event_type,
    uint32_t event_category,
    uint32_t event_id,
    uint32_t timestamp,
    uint32_t num_strings,
    uint32_t data_ptr,
    uint32_t data_len,
    uint32_t out_record_num_ptr
) {
    const uint8_t *data = (const uint8_t *)(uintptr_t)data_ptr;
    uint32_t *out_rec_num = (uint32_t *)(uintptr_t)out_record_num_ptr;
    ElfClientHandle *h;
    ElfLogStore *log;
    uint32_t rec_offset;
    uint32_t total_len;
    uint32_t rec_num;
    uint32_t idx;
    uint32_t st;
    ensure_init();
    st = elfclnt_validate_event_type(event_type);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    h = find_handle(handle_id);
    if (h == (ElfClientHandle *)0) {
        return STATUS_INVALID_HANDLE;
    }
    if (h->flags & ELF_LOG_HANDLE_BACKUP_LOG) {
        return STATUS_ACCESS_DENIED;
    }
    if (data_len > 0U && data == (const uint8_t *)0) {
        return STATUS_INVALID_PARAMETER;
    }
    log = &g_logs[h->log_slot];
    if (log->record_count >= ELF_MAX_RECORDS_PER_LOG) {
        log->is_full = 1U;
        return STATUS_NO_MORE_ENTRIES;
    }
    if (data_len > (ELF_LOG_BUFFER_SIZE - ELF_RECORD_MIN_SIZE)) {
        return STATUS_BUFFER_TOO_SMALL;
    }
    total_len = align4(ELF_RECORD_HEADER_SIZE + data_len + ELF_RECORD_TRAILING_LENGTH_SIZE);
    if (log->write_pos + total_len > ELF_LOG_BUFFER_SIZE) {
        log->is_full = 1U;
        return STATUS_BUFFER_TOO_SMALL;
    }
    rec_offset = log->write_pos;
    rec_num = log->next_record_num++;
    if (log->oldest_record_num == 0U) {
        log->oldest_record_num = rec_num;
    }
    byte_zero(log->data + rec_offset, total_len);
    st = elfclnt_serialize_record_header(
        (uint32_t)(uintptr_t)(log->data + rec_offset),
        total_len,
        total_len,
        rec_num,
        timestamp,
        timestamp,
        event_id,
        event_type,
        num_strings,
        event_category,
        0U,
        0U,
        ELF_RECORD_HEADER_SIZE,
        0U,
        ELF_RECORD_HEADER_SIZE,
        data_len,
        ELF_RECORD_HEADER_SIZE
    );
    if (st != STATUS_SUCCESS) {
        return st;
    }
    if (data_len > 0U) {
        byte_copy(log->data + rec_offset + ELF_RECORD_HEADER_SIZE, data, data_len);
    }
    write_le32(log->data + rec_offset + total_len - 4U, total_len);
    idx = log->record_count;
    log->offsets[idx] = rec_offset;
    log->lengths[idx] = total_len;
    log->record_nums[idx] = rec_num;
    log->record_count++;
    log->write_pos += total_len;
    if (out_rec_num != (uint32_t *)0) {
        *out_rec_num = rec_num;
    }
    return STATUS_SUCCESS;
}

__attribute__((export_name("elfclnt_read_event_log")))
uint32_t elfclnt_read_event_log(
    uint32_t handle_id,
    uint32_t read_flags,
    uint32_t record_number,
    uint32_t out_buf_ptr,
    uint32_t out_cap,
    uint32_t out_bytes_read_ptr,
    uint32_t out_bytes_needed_ptr
) {
    uint8_t *out_buf = (uint8_t *)(uintptr_t)out_buf_ptr;
    uint32_t *out_read = (uint32_t *)(uintptr_t)out_bytes_read_ptr;
    uint32_t *out_needed = (uint32_t *)(uintptr_t)out_bytes_needed_ptr;
    ElfClientHandle *h;
    ElfLogStore *log;
    uint32_t st;
    uint32_t is_seek;
    uint32_t is_forward;
    uint32_t cur_idx;
    uint32_t bytes_read = 0U;
    uint32_t found = 0U;

    ensure_init();
    if (out_buf == (uint8_t *)0 || out_read == (uint32_t *)0 || out_needed == (uint32_t *)0) {
        return STATUS_INVALID_PARAMETER;
    }
    *out_read = 0U;
    *out_needed = 0U;
    st = elfclnt_validate_read_flags(read_flags);
    if (st != STATUS_SUCCESS) {
        return st;
    }
    h = find_handle(handle_id);
    if (h == (ElfClientHandle *)0) {
        return STATUS_INVALID_HANDLE;
    }
    log = &g_logs[h->log_slot];
    if (log->record_count == 0U) {
        return STATUS_END_OF_FILE;
    }
    is_seek = (read_flags & EVENTLOG_SEEK_READ) ? 1U : 0U;
    is_forward = (read_flags & EVENTLOG_FORWARDS_READ) ? 1U : 0U;

    if (is_seek) {
        uint32_t i;
        for (i = 0U; i < log->record_count; i++) {
            if (log->record_nums[i] == record_number) {
                cur_idx = i;
                found = 1U;
                break;
            }
        }
        if (!found) {
            return STATUS_INVALID_PARAMETER;
        }
        h->flags &= ~ELF_LOG_HANDLE_INVALID_FOR_READ;
    } else {
        if (h->flags & ELF_LOG_HANDLE_INVALID_FOR_READ) {
            h->seek_record_pos = is_forward ? 0U : (log->record_count - 1U);
            h->flags &= ~ELF_LOG_HANDLE_INVALID_FOR_READ;
        }
        cur_idx = h->seek_record_pos;
        if (is_forward) {
            if (cur_idx >= log->record_count) {
                return STATUS_END_OF_FILE;
            }
        } else {
            if (cur_idx == 0U && !(h->flags & ELF_LOG_HANDLE_LAST_READ_FORWARD) && log->record_count > 0U) {
                cur_idx = log->record_count - 1U;
            }
            if (cur_idx >= log->record_count) {
                return STATUS_END_OF_FILE;
            }
        }
    }

    if (is_forward) {
        h->flags |= ELF_LOG_HANDLE_LAST_READ_FORWARD;
    } else {
        h->flags &= ~ELF_LOG_HANDLE_LAST_READ_FORWARD;
    }

    while (1) {
        uint32_t rec_len = log->lengths[cur_idx];
        uint32_t rec_off = log->offsets[cur_idx];
        if (bytes_read + rec_len > out_cap) {
            if (bytes_read == 0U) {
                *out_needed = rec_len;
                return STATUS_BUFFER_TOO_SMALL;
            }
            break;
        }
        byte_copy(out_buf + bytes_read, log->data + rec_off, rec_len);
        bytes_read += rec_len;

        if (is_forward) {
            cur_idx++;
            h->seek_record_pos = cur_idx;
            if (cur_idx >= log->record_count) {
                break;
            }
        } else {
            if (cur_idx == 0U) {
                h->seek_record_pos = log->record_count;
                break;
            }
            cur_idx--;
            h->seek_record_pos = cur_idx;
        }
    }

    *out_read = bytes_read;
    return STATUS_SUCCESS;
}
