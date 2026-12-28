/*
 * NT 5.1 Terminal Concentrator Service (TCSERV) standalone C -> WASM port.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/base/headless/tcsrv/:
 *   inc/tcsrvc.h      - CLIENT_INFO, SERVICE_PORT (3876), MAX_BUFFER_SIZE (256),
 *                       TCSERV_MUTEX_NAME, HKEY_TCSERV_PARAMETER_KEY, TCSERV_NAME
 *   server/tcsrv.h    - MAX_TERMINAL_WIDTH (80), MAX_REGISTRY_NAME_SIZE (256),
 *                       MAX_QUEUE_SIZE (1024), SAME_ALL/SAME_DEVICE/
 *                       DIFFERENT_DEVICES/DIFFERENT_SESSION, DEFAULT_BAUD_RATE (9600),
 *                       CONNECTION_INFO, COM_PORT_INFO
 *   server/utils.c    - FindDevice, GetComPortParameters defaults, Enqueue,
 *                       GetBufferInfo
 *   server/handler.c  - ServiceControlHandler, UpdateChanges, ComPortInfoCompare
 *   server/init.c     - ServerSocket, AddComPort, InitializeComPort, InitializeThread
 *   server/bridge.c   - bridge, updateComPort, updateClients, CleanupSocket
 *   server/main.c     - ServiceEntry initial SERVICE_STATUS, InitializeComPortConnection
 *   server/unlo.c     - DeleteComPort, Shutdown
 */

#include <stdint.h>

#ifdef __wasm__
#define TCSRV_EXPORT __attribute__((visibility("default")))
#else
#define TCSRV_EXPORT
#endif

/* Constants from inc/tcsrvc.h */
#define TCSRV_SERVICE_PORT        3876u
#define TCSRV_MAX_BUFFER_SIZE     256u

/* Constants from server/tcsrv.h */
#define TCSRV_MAX_TERMINAL_WIDTH  80u
#define TCSRV_MAX_REG_NAME_SIZE   256u
#define TCSRV_MAX_QUEUE_SIZE      1024u
#define TCSRV_SAME_ALL            0u
#define TCSRV_SAME_DEVICE         1u
#define TCSRV_DIFFERENT_DEVICES   2u
#define TCSRV_DIFFERENT_SESSION   4u
#define TCSRV_DEFAULT_BAUD_RATE   9600u

/* Serial defaults from server/utils.c GetComPortParameters (ntddser.h) */
#define TCSRV_STOP_BIT_1          0u
#define TCSRV_NO_PARITY           0u
#define TCSRV_SERIAL_DATABITS_8   8u

/* Serial timeout defaults from server/init.c InitializeComPort */
#define TCSRV_MAXULONG            0xFFFFFFFFu

/* Win32 service status and control constants used in main.c / handler.c / unlo.c */
#define TCSRV_SERVICE_WIN32_OWN_PROCESS  0x00000010u
#define TCSRV_SERVICE_STOPPED            1u
#define TCSRV_SERVICE_START_PENDING      2u
#define TCSRV_SERVICE_STOP_PENDING       3u
#define TCSRV_SERVICE_RUNNING            4u
#define TCSRV_SERVICE_PAUSED             7u

#define TCSRV_SERVICE_ACCEPT_STOP        0x00000001u
#define TCSRV_SERVICE_ACCEPT_SHUTDOWN    0x00000004u
#define TCSRV_SERVICE_ACCEPT_PARAMCHANGE 0x00000008u

#define TCSRV_SERVICE_CONTROL_STOP       1u
#define TCSRV_SERVICE_CONTROL_SHUTDOWN   5u
#define TCSRV_SERVICE_CONTROL_PARAMCHG   6u

#define TCSRV_DEFAULT_WAIT_HINT_MS       60000u
#define TCSRV_WSA_VERSION_2_2            514u /* 0x0202 in init.c ServerSocket */

/* NTSTATUS-style return codes */
#define TCSRV_STATUS_SUCCESS             0u
#define TCSRV_STATUS_NO_MEMORY           0xC0000017u
#define TCSRV_STATUS_NOT_FOUND           0xC0000034u
#define TCSRV_STATUS_INVALID_PARAM       0xC000000Du
#define TCSRV_STATUS_CANCELLED           0xC0000120u
#define TCSRV_STATUS_SHUTTING_DOWN       0xC00002FEu

/* Event bit positions matching COM_PORT_INFO.Events[0..3] in bridge.c */
#define TCSRV_EVT_TERMINATE_SERVICE      (1u << 0)
#define TCSRV_EVT_NEW_SOCKET             (1u << 1)
#define TCSRV_EVT_COM_READ_COMPLETE      (1u << 2)
#define TCSRV_EVT_DELETE_PORT            (1u << 3)

/* Static pool bounds for freestanding WASM */
#define TCSRV_MAX_PORTS                  8u
#define TCSRV_MAX_CONNS                  16u
#define TCSRV_MAX_NAME_LEN               64u
#define TCSRV_INVALID_IDX                0xFFFFFFFFu

/* Wire layout of CLIENT_INFO from inc/tcsrvc.h (ANSI TCHAR build) */
#define TCSRV_CLIENT_INFO_SIZE           (4u + TCSRV_MAX_BUFFER_SIZE)

/* Server identity strings from inc/tcsrvc.h */
static const uint8_t g_tcserv_name[] = "TCSERV";
static const uint8_t g_tcserv_mutex_name[] = "Microsoft-TCSERV-Mutex";
static const uint8_t g_tcserv_param_key[] =
    "System\\CurrentControlSet\\Services\\TCSERV\\Parameters";

/* Static copy/compare helpers (no libc memcpy/memset/strcmp) */
static void tc_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void tc_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t tc_cstr_len(const uint8_t *s, uint32_t max_len) {
    uint32_t i;
    for (i = 0u; i < max_len; i++) {
        if (s[i] == 0u) {
            return i;
        }
    }
    return max_len;
}

static uint32_t tc_str_eq_len(const uint8_t *a, const uint8_t *b, uint32_t b_len, uint32_t max_a) {
    uint32_t i;
    if (b_len >= max_a) {
        b_len = max_a - 1u;
    }
    for (i = 0u; i < b_len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return (a[b_len] == 0u) ? 1u : 0u;
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

/* CONNECTION_INFO from server/tcsrv.h */
typedef struct {
    uint32_t in_use;
    uint32_t is_pending;    /* 1 while on COM_PORT_INFO.Sockets, 0 on Connections */
    uint32_t socket_id;
    uint32_t port_idx;
    uint32_t flags;         /* ClientInfo.len: non-zero requests backlog on attach */
    uint32_t bytes_recvd;
    uint32_t bytes_sent;
    uint32_t closed;
    uint8_t buffer[TCSRV_MAX_BUFFER_SIZE];
} tc_connection_t;

/* COM_PORT_INFO from server/tcsrv.h */
typedef struct {
    uint32_t in_use;
    uint32_t events;        /* Events[0..3] bitmask */
    uint32_t terminate_event;
    uint32_t shutting_down;
    uint32_t deleted;
    uint32_t wsa_error;     /* Overlapped.Internal status */
    uint32_t bytes_read;    /* Overlapped.InternalHigh */
    uint32_t baud_rate;
    uint8_t parity;
    uint8_t stop_bits;
    uint8_t word_length;
    uint8_t pad0;
    uint32_t read_interval_timeout;
    uint32_t read_total_mult;
    uint32_t read_total_const;
    uint32_t write_total_mult;
    uint32_t write_total_const;
    uint32_t head;
    uint32_t tail;
    uint32_t number;
    uint32_t com_tx_len;
    uint32_t broadcast_count;
    uint32_t device_len;
    uint32_t name_len;
    uint8_t device[TCSRV_MAX_NAME_LEN];
    uint8_t name[TCSRV_MAX_NAME_LEN];
    uint8_t queue[TCSRV_MAX_QUEUE_SIZE];
    uint8_t buffer[TCSRV_MAX_BUFFER_SIZE];
    uint8_t com_tx_buf[TCSRV_MAX_BUFFER_SIZE];
} tc_com_port_t;

/* Global service state mirroring server/tcsrv.h and server/main.c */
static uint32_t g_service_type;
static uint32_t g_service_state;
static uint32_t g_controls_accepted;
static uint32_t g_checkpoint;
static uint32_t g_wait_hint;
static uint32_t g_exit_status;
static uint32_t g_main_socket_open;
static uint32_t g_terminate_service;
static uint32_t g_wsa_version;
static uint32_t g_port_count;

static tc_com_port_t g_ports[TCSRV_MAX_PORTS];
static tc_connection_t g_conns[TCSRV_MAX_CONNS];

/* Shared I/O staging buffers for host-WASM calls */
static uint8_t g_scratch_buf[TCSRV_MAX_BUFFER_SIZE];
static uint8_t g_out_buf[TCSRV_MAX_QUEUE_SIZE];
static uint32_t g_out_len;
static uint32_t g_out_chunks;
static uint8_t g_device_buf[TCSRV_MAX_NAME_LEN];
static uint8_t g_name_buf[TCSRV_MAX_NAME_LEN];
static uint8_t g_client_info_buf[TCSRV_CLIENT_INFO_SIZE];

/* Internal helpers */
static void tc_init_port_timeouts(tc_com_port_t *p) {
    /* server/init.c InitializeComPort */
    p->read_interval_timeout = TCSRV_MAXULONG;
    p->read_total_mult = TCSRV_MAXULONG;
    p->read_total_const = TCSRV_MAXULONG - 1u;
    p->write_total_mult = TCSRV_MAXULONG;
    p->write_total_const = TCSRV_MAXULONG;
}

static void tc_reset_port(tc_com_port_t *p) {
    p->in_use = 0u;
    p->events = 0u;
    p->terminate_event = 0u;
    p->shutting_down = 0u;
    p->deleted = 0u;
    p->wsa_error = TCSRV_STATUS_SUCCESS;
    p->bytes_read = 0u;
    p->baud_rate = TCSRV_DEFAULT_BAUD_RATE;
    p->parity = (uint8_t)TCSRV_NO_PARITY;
    p->stop_bits = (uint8_t)TCSRV_STOP_BIT_1;
    p->word_length = (uint8_t)TCSRV_SERIAL_DATABITS_8;
    p->pad0 = 0u;
    tc_init_port_timeouts(p);
    p->head = 0u;
    p->tail = 0u;
    p->number = 0u;
    p->com_tx_len = 0u;
    p->broadcast_count = 0u;
    p->device_len = 0u;
    p->name_len = 0u;
    tc_zero_bytes(p->device, TCSRV_MAX_NAME_LEN);
    tc_zero_bytes(p->name, TCSRV_MAX_NAME_LEN);
    tc_zero_bytes(p->queue, TCSRV_MAX_QUEUE_SIZE);
    tc_zero_bytes(p->buffer, TCSRV_MAX_BUFFER_SIZE);
    tc_zero_bytes(p->com_tx_buf, TCSRV_MAX_BUFFER_SIZE);
}

static void tc_reset_conn(tc_connection_t *c) {
    c->in_use = 0u;
    c->is_pending = 0u;
    c->socket_id = 0u;
    c->port_idx = TCSRV_INVALID_IDX;
    c->flags = 0u;
    c->bytes_recvd = 0u;
    c->bytes_sent = 0u;
    c->closed = 0u;
    tc_zero_bytes(c->buffer, TCSRV_MAX_BUFFER_SIZE);
}

static uint32_t tc_queue_count(const tc_com_port_t *p) {
    if (p->tail >= p->head) {
        return p->tail - p->head;
    }
    return TCSRV_MAX_QUEUE_SIZE - (p->head - p->tail);
}

static uint32_t tc_active_conn_count(uint32_t port_idx) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < TCSRV_MAX_CONNS; i++) {
        if (g_conns[i].in_use && !g_conns[i].is_pending && g_conns[i].port_idx == port_idx) {
            count++;
        }
    }
    return count;
}

static uint32_t tc_pending_conn_count(uint32_t port_idx) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < TCSRV_MAX_CONNS; i++) {
        if (g_conns[i].in_use && g_conns[i].is_pending && g_conns[i].port_idx == port_idx) {
            count++;
        }
    }
    return count;
}

/* server/utils.c Enqueue */
static void tc_enqueue_port_buffer(tc_com_port_t *p) {
    uint32_t i;
    uint32_t size = p->bytes_read;
    uint32_t j = p->tail;
    uint32_t k = p->head;
    if (size > TCSRV_MAX_BUFFER_SIZE) {
        size = TCSRV_MAX_BUFFER_SIZE;
    }
    for (i = 0u; i < size; i++) {
        p->queue[j] = p->buffer[i];
        j = (j + 1u) % TCSRV_MAX_QUEUE_SIZE;
        if (k == j) {
            k = (k + 1u) % TCSRV_MAX_QUEUE_SIZE;
        }
    }
    p->head = k;
    p->tail = j;
    p->number = tc_queue_count(p);
}

/* server/utils.c GetBufferInfo: copies circular buffer [head..tail) in 256-byte chunks */
static uint32_t tc_snapshot_buffer_info(const tc_com_port_t *p, uint8_t *dst) {
    uint32_t i;
    uint32_t chunk_size = 0u;
    uint32_t total = 0u;
    uint32_t chunks = 0u;
    for (i = p->head; i != p->tail; i = (i + 1u) % TCSRV_MAX_QUEUE_SIZE) {
        dst[total] = p->queue[i];
        total++;
        chunk_size++;
        if (chunk_size == TCSRV_MAX_BUFFER_SIZE) {
            chunks++;
            chunk_size = 0u;
        }
    }
    if (chunk_size > 0u) {
        chunks++;
    }
    g_out_chunks = chunks;
    return total;
}

/* server/utils.c FindDevice: matches either Device or Name */
static uint32_t tc_find_device_ptr(const uint8_t *dev, uint32_t dev_len) {
    uint32_t i;
    for (i = 0u; i < TCSRV_MAX_PORTS; i++) {
        if (!g_ports[i].in_use) {
            continue;
        }
        if (tc_str_eq_len(g_ports[i].device, dev, dev_len, TCSRV_MAX_NAME_LEN) ||
            tc_str_eq_len(g_ports[i].name, dev, dev_len, TCSRV_MAX_NAME_LEN)) {
            return i;
        }
    }
    return TCSRV_INVALID_IDX;
}

/* server/handler.c ComPortInfoCompare */
static uint32_t tc_compare_port_fields(
    const tc_com_port_t *a,
    const uint8_t *dev_b,
    uint32_t dev_b_len,
    const uint8_t *name_b,
    uint32_t name_b_len,
    uint32_t baud_b,
    uint8_t word_b,
    uint8_t parity_b,
    uint8_t stop_b
) {
    if (!tc_str_eq_len(a->device, dev_b, dev_b_len, TCSRV_MAX_NAME_LEN)) {
        return TCSRV_DIFFERENT_DEVICES;
    }
    if (a->parity != parity_b ||
        a->stop_bits != stop_b ||
        a->word_length != word_b ||
        a->baud_rate != baud_b) {
        return TCSRV_SAME_DEVICE;
    }
    if (!tc_str_eq_len(a->name, name_b, name_b_len, TCSRV_MAX_NAME_LEN)) {
        return TCSRV_DIFFERENT_SESSION;
    }
    return TCSRV_SAME_ALL;
}

static void tc_shutdown_port(uint32_t port_idx) {
    uint32_t i;
    tc_com_port_t *p = &g_ports[port_idx];
    if (!p->in_use) {
        return;
    }
    p->shutting_down = 1u;
    for (i = 0u; i < TCSRV_MAX_CONNS; i++) {
        if (g_conns[i].in_use && g_conns[i].port_idx == port_idx) {
            g_conns[i].closed = 1u;
            tc_reset_conn(&g_conns[i]);
        }
    }
    p->terminate_event = 1u;
    tc_reset_port(p);
    if (g_port_count > 0u) {
        g_port_count--;
    }
}

/* server/bridge.c CleanupSocket */
static uint32_t tc_cleanup_socket_internal(uint32_t conn_idx) {
    uint32_t port_idx;
    if (conn_idx >= TCSRV_MAX_CONNS || !g_conns[conn_idx].in_use) {
        return TCSRV_STATUS_NOT_FOUND;
    }
    port_idx = g_conns[conn_idx].port_idx;
    tc_reset_conn(&g_conns[conn_idx]);
    if (port_idx < TCSRV_MAX_PORTS && g_ports[port_idx].in_use && g_ports[port_idx].shutting_down) {
        if (tc_active_conn_count(port_idx) == 0u) {
            g_ports[port_idx].terminate_event = 1u;
        }
    }
    return TCSRV_STATUS_SUCCESS;
}

static uint32_t tc_add_port_internal(
    const uint8_t *dev,
    uint32_t dev_len,
    const uint8_t *name,
    uint32_t name_len,
    uint32_t baud_rate,
    uint32_t word_len,
    uint32_t parity,
    uint32_t stop_bits
) {
    uint32_t i;
    if (dev_len == 0u || dev_len >= TCSRV_MAX_NAME_LEN) {
        return TCSRV_INVALID_IDX;
    }
    if (name_len >= TCSRV_MAX_NAME_LEN) {
        name_len = TCSRV_MAX_NAME_LEN - 1u;
    }
    for (i = 0u; i < TCSRV_MAX_PORTS; i++) {
        if (!g_ports[i].in_use) {
            tc_com_port_t *p = &g_ports[i];
            tc_reset_port(p);
            p->in_use = 1u;
            tc_copy_bytes(p->device, dev, dev_len);
            p->device[dev_len] = 0u;
            p->device_len = dev_len;
            if (name_len > 0u) {
                tc_copy_bytes(p->name, name, name_len);
                p->name[name_len] = 0u;
                p->name_len = name_len;
            }
            p->baud_rate = (baud_rate == 0u) ? TCSRV_DEFAULT_BAUD_RATE : baud_rate;
            p->word_length = (uint8_t)((word_len == 0u) ? TCSRV_SERIAL_DATABITS_8 : word_len);
            p->parity = (uint8_t)parity;
            p->stop_bits = (uint8_t)stop_bits;
            p->events = g_terminate_service ? TCSRV_EVT_TERMINATE_SERVICE : 0u;
            tc_init_port_timeouts(p);
            g_port_count++;
            return i;
        }
    }
    return TCSRV_INVALID_IDX;
}

static uint32_t tc_alloc_connection(uint32_t port_idx, uint32_t socket_id, uint32_t flags) {
    uint32_t i;
    if (g_service_state == TCSRV_SERVICE_STOP_PENDING) {
        return TCSRV_INVALID_IDX;
    }
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return TCSRV_INVALID_IDX;
    }
    if (g_ports[port_idx].shutting_down) {
        return TCSRV_INVALID_IDX;
    }
    for (i = 0u; i < TCSRV_MAX_CONNS; i++) {
        if (!g_conns[i].in_use) {
            tc_reset_conn(&g_conns[i]);
            g_conns[i].in_use = 1u;
            g_conns[i].is_pending = 1u;
            g_conns[i].socket_id = socket_id;
            g_conns[i].port_idx = port_idx;
            g_conns[i].flags = flags;
            g_ports[port_idx].events |= TCSRV_EVT_NEW_SOCKET;
            return i;
        }
    }
    return TCSRV_INVALID_IDX;
}

/* =========================================================================
 * Exported WASM API
 * ========================================================================= */

TCSRV_EXPORT uint32_t tcsrv_service_port(void) {
    return TCSRV_SERVICE_PORT;
}

TCSRV_EXPORT uint32_t tcsrv_max_buffer_size(void) {
    return TCSRV_MAX_BUFFER_SIZE;
}

TCSRV_EXPORT uint32_t tcsrv_max_queue_size(void) {
    return TCSRV_MAX_QUEUE_SIZE;
}

TCSRV_EXPORT uint32_t tcsrv_max_terminal_width(void) {
    return TCSRV_MAX_TERMINAL_WIDTH;
}

TCSRV_EXPORT uint32_t tcsrv_max_registry_name_size(void) {
    return TCSRV_MAX_REG_NAME_SIZE;
}

TCSRV_EXPORT uint32_t tcsrv_default_baud_rate(void) {
    return TCSRV_DEFAULT_BAUD_RATE;
}

TCSRV_EXPORT uint32_t tcsrv_client_info_size(void) {
    return TCSRV_CLIENT_INFO_SIZE;
}

TCSRV_EXPORT uint32_t tcsrv_service_name_ptr(void) {
    return (uint32_t)(uintptr_t)g_tcserv_name;
}

TCSRV_EXPORT uint32_t tcsrv_mutex_name_ptr(void) {
    return (uint32_t)(uintptr_t)g_tcserv_mutex_name;
}

TCSRV_EXPORT uint32_t tcsrv_param_key_ptr(void) {
    return (uint32_t)(uintptr_t)g_tcserv_param_key;
}

TCSRV_EXPORT uint32_t tcsrv_get_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch_buf;
}

TCSRV_EXPORT uint32_t tcsrv_get_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_out_buf;
}

TCSRV_EXPORT uint32_t tcsrv_get_out_len(void) {
    return g_out_len;
}

TCSRV_EXPORT uint32_t tcsrv_get_out_chunks(void) {
    return g_out_chunks;
}

TCSRV_EXPORT uint32_t tcsrv_get_device_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_device_buf;
}

TCSRV_EXPORT uint32_t tcsrv_get_name_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_name_buf;
}

TCSRV_EXPORT uint32_t tcsrv_get_client_info_ptr(void) {
    return (uint32_t)(uintptr_t)g_client_info_buf;
}

/* Service lifecycle: server/main.c ServiceEntry + server/init.c ServerSocket */
TCSRV_EXPORT uint32_t tcsrv_init(void) {
    uint32_t i;
    g_service_type = TCSRV_SERVICE_WIN32_OWN_PROCESS;
    g_service_state = TCSRV_SERVICE_START_PENDING;
    g_controls_accepted =
        TCSRV_SERVICE_ACCEPT_SHUTDOWN |
        TCSRV_SERVICE_ACCEPT_STOP |
        TCSRV_SERVICE_ACCEPT_PARAMCHANGE;
    g_checkpoint = 1u;
    g_wait_hint = TCSRV_DEFAULT_WAIT_HINT_MS;
    g_exit_status = TCSRV_STATUS_SUCCESS;
    g_main_socket_open = 1u;
    g_terminate_service = 0u;
    g_wsa_version = TCSRV_WSA_VERSION_2_2;
    g_port_count = 0u;
    g_out_len = 0u;
    g_out_chunks = 0u;
    tc_zero_bytes(g_scratch_buf, TCSRV_MAX_BUFFER_SIZE);
    tc_zero_bytes(g_out_buf, TCSRV_MAX_QUEUE_SIZE);
    tc_zero_bytes(g_device_buf, TCSRV_MAX_NAME_LEN);
    tc_zero_bytes(g_name_buf, TCSRV_MAX_NAME_LEN);
    tc_zero_bytes(g_client_info_buf, TCSRV_CLIENT_INFO_SIZE);
    for (i = 0u; i < TCSRV_MAX_PORTS; i++) {
        tc_reset_port(&g_ports[i]);
    }
    for (i = 0u; i < TCSRV_MAX_CONNS; i++) {
        tc_reset_conn(&g_conns[i]);
    }
    return TCSRV_STATUS_SUCCESS;
}

/* Transition START_PENDING -> RUNNING matching main.c ProcessRequests */
TCSRV_EXPORT uint32_t tcsrv_start(void) {
    if (g_service_state != TCSRV_SERVICE_START_PENDING) {
        return g_service_state;
    }
    g_service_state = TCSRV_SERVICE_RUNNING;
    return g_service_state;
}

/* server/handler.c ServiceControlHandler */
TCSRV_EXPORT uint32_t tcsrv_service_control(uint32_t opcode) {
    uint32_t i;
    switch (opcode) {
    case TCSRV_SERVICE_CONTROL_STOP:
    case TCSRV_SERVICE_CONTROL_SHUTDOWN:
        g_service_state = TCSRV_SERVICE_STOP_PENDING;
        g_main_socket_open = 0u;
        return g_service_state;
    case TCSRV_SERVICE_CONTROL_PARAMCHG:
        if (g_service_state != TCSRV_SERVICE_RUNNING) {
            return g_service_state;
        }
        g_service_state = TCSRV_SERVICE_PAUSED;
        for (i = 0u; i < TCSRV_MAX_PORTS; i++) {
            if (g_ports[i].in_use) {
                g_ports[i].deleted = 1u;
            }
        }
        return g_service_state;
    default:
        return g_service_state;
    }
}

/* server/unlo.c Shutdown */
TCSRV_EXPORT uint32_t tcsrv_shutdown(uint32_t status) {
    uint32_t i;
    g_terminate_service = 1u;
    g_main_socket_open = 0u;
    for (i = 0u; i < TCSRV_MAX_PORTS; i++) {
        if (g_ports[i].in_use) {
            g_ports[i].events |= TCSRV_EVT_TERMINATE_SERVICE;
            tc_shutdown_port(i);
        }
    }
    g_exit_status = status;
    g_service_state = TCSRV_SERVICE_STOPPED;
    return g_service_state;
}

TCSRV_EXPORT uint32_t tcsrv_get_service_type(void) {
    return g_service_type;
}

TCSRV_EXPORT uint32_t tcsrv_get_service_state(void) {
    return g_service_state;
}

TCSRV_EXPORT uint32_t tcsrv_get_controls_accepted(void) {
    return g_controls_accepted;
}

TCSRV_EXPORT uint32_t tcsrv_get_wait_hint(void) {
    return g_wait_hint;
}

TCSRV_EXPORT uint32_t tcsrv_get_exit_status(void) {
    return g_exit_status;
}

TCSRV_EXPORT uint32_t tcsrv_is_main_socket_open(void) {
    return g_main_socket_open;
}

TCSRV_EXPORT uint32_t tcsrv_get_wsa_version(void) {
    return g_wsa_version;
}

/* Port table and registry reconciliation: init.c / handler.c / utils.c / unlo.c */
TCSRV_EXPORT uint32_t tcsrv_add_port(
    uint32_t dev_len,
    uint32_t name_len,
    uint32_t baud_rate,
    uint32_t word_len,
    uint32_t parity,
    uint32_t stop_bits
) {
    return tc_add_port_internal(
        g_device_buf, dev_len,
        g_name_buf, name_len,
        baud_rate, word_len, parity, stop_bits
    );
}

TCSRV_EXPORT uint32_t tcsrv_find_device(uint32_t len) {
    return tc_find_device_ptr(g_device_buf, len);
}

TCSRV_EXPORT uint32_t tcsrv_compare_ports(uint32_t idx_a, uint32_t idx_b) {
    if (idx_a >= TCSRV_MAX_PORTS || idx_b >= TCSRV_MAX_PORTS ||
        !g_ports[idx_a].in_use || !g_ports[idx_b].in_use) {
        return TCSRV_DIFFERENT_DEVICES;
    }
    return tc_compare_port_fields(
        &g_ports[idx_a],
        g_ports[idx_b].device, g_ports[idx_b].device_len,
        g_ports[idx_b].name, g_ports[idx_b].name_len,
        g_ports[idx_b].baud_rate,
        g_ports[idx_b].word_length,
        g_ports[idx_b].parity,
        g_ports[idx_b].stop_bits
    );
}

/* server/handler.c UpdateChanges mark/reconcile/sweep */
TCSRV_EXPORT uint32_t tcsrv_param_reconcile(
    uint32_t dev_len,
    uint32_t name_len,
    uint32_t baud_rate,
    uint32_t word_len,
    uint32_t parity,
    uint32_t stop_bits
) {
    uint32_t i;
    uint32_t eff_baud = (baud_rate == 0u) ? TCSRV_DEFAULT_BAUD_RATE : baud_rate;
    uint8_t eff_word = (uint8_t)((word_len == 0u) ? TCSRV_SERIAL_DATABITS_8 : word_len);
    uint8_t eff_parity = (uint8_t)parity;
    uint8_t eff_stop = (uint8_t)stop_bits;

    if (g_service_state != TCSRV_SERVICE_PAUSED) {
        return TCSRV_INVALID_IDX;
    }
    if (name_len >= TCSRV_MAX_NAME_LEN) {
        name_len = TCSRV_MAX_NAME_LEN - 1u;
    }
    for (i = 0u; i < TCSRV_MAX_PORTS; i++) {
        uint32_t cmp;
        if (!g_ports[i].in_use) {
            continue;
        }
        cmp = tc_compare_port_fields(
            &g_ports[i],
            g_device_buf, dev_len,
            g_name_buf, name_len,
            eff_baud, eff_word, eff_parity, eff_stop
        );
        if (cmp == TCSRV_SAME_ALL) {
            g_ports[i].deleted = 0u;
            return TCSRV_SAME_ALL;
        }
        if (cmp == TCSRV_DIFFERENT_SESSION) {
            g_ports[i].deleted = 0u;
            tc_zero_bytes(g_ports[i].name, TCSRV_MAX_NAME_LEN);
            if (name_len > 0u) {
                tc_copy_bytes(g_ports[i].name, g_name_buf, name_len);
                g_ports[i].name[name_len] = 0u;
            }
            g_ports[i].name_len = name_len;
            return TCSRV_DIFFERENT_SESSION;
        }
        if (cmp == TCSRV_SAME_DEVICE) {
            /* Leave existing port marked deleted and add the new config */
            tc_add_port_internal(
                g_device_buf, dev_len,
                g_name_buf, name_len,
                eff_baud, eff_word, eff_parity, eff_stop
            );
            return TCSRV_SAME_DEVICE;
        }
    }
    tc_add_port_internal(
        g_device_buf, dev_len,
        g_name_buf, name_len,
        eff_baud, eff_word, eff_parity, eff_stop
    );
    return TCSRV_DIFFERENT_DEVICES;
}

TCSRV_EXPORT uint32_t tcsrv_param_sweep_and_resume(void) {
    uint32_t i;
    uint32_t removed = 0u;
    if (g_service_state != TCSRV_SERVICE_PAUSED) {
        return 0u;
    }
    for (i = 0u; i < TCSRV_MAX_PORTS; i++) {
        if (g_ports[i].in_use && g_ports[i].deleted) {
            tc_shutdown_port(i);
            removed++;
        }
    }
    g_service_state = TCSRV_SERVICE_RUNNING;
    return removed;
}

/* server/unlo.c DeleteComPort */
TCSRV_EXPORT uint32_t tcsrv_delete_port(uint32_t port_idx) {
    if (g_service_state == TCSRV_SERVICE_STOP_PENDING) {
        return TCSRV_STATUS_SUCCESS;
    }
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return TCSRV_STATUS_NOT_FOUND;
    }
    g_ports[port_idx].events |= TCSRV_EVT_DELETE_PORT;
    tc_shutdown_port(port_idx);
    return TCSRV_STATUS_SUCCESS;
}

TCSRV_EXPORT uint32_t tcsrv_port_count(void) {
    return g_port_count;
}

TCSRV_EXPORT uint32_t tcsrv_port_is_active(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS) {
        return 0u;
    }
    return g_ports[port_idx].in_use;
}

TCSRV_EXPORT uint32_t tcsrv_port_baud_rate(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return g_ports[port_idx].baud_rate;
}

TCSRV_EXPORT uint32_t tcsrv_port_line_control(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return ((uint32_t)g_ports[port_idx].word_length) |
           ((uint32_t)g_ports[port_idx].parity << 8) |
           ((uint32_t)g_ports[port_idx].stop_bits << 16);
}

TCSRV_EXPORT uint32_t tcsrv_port_is_shutting_down(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return g_ports[port_idx].shutting_down;
}

TCSRV_EXPORT uint32_t tcsrv_port_is_deleted(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return g_ports[port_idx].deleted;
}

TCSRV_EXPORT uint32_t tcsrv_port_conn_count(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return tc_active_conn_count(port_idx);
}

TCSRV_EXPORT uint32_t tcsrv_port_pending_count(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return tc_pending_conn_count(port_idx);
}

TCSRV_EXPORT uint32_t tcsrv_port_queue_head(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return g_ports[port_idx].head;
}

TCSRV_EXPORT uint32_t tcsrv_port_queue_tail(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return g_ports[port_idx].tail;
}

TCSRV_EXPORT uint32_t tcsrv_port_queue_len(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return tc_queue_count(&g_ports[port_idx]);
}

TCSRV_EXPORT uint32_t tcsrv_port_event_mask(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return g_ports[port_idx].events;
}

/* Client attachment: server/main.c InitializeComPortConnection */
TCSRV_EXPORT uint32_t tcsrv_connect_client_info(uint32_t socket_id, uint32_t raw_len) {
    uint32_t flags;
    uint32_t dev_len;
    uint32_t port_idx;
    if (raw_len < 4u || raw_len > TCSRV_CLIENT_INFO_SIZE) {
        return TCSRV_INVALID_IDX;
    }
    flags = read_u32_le(g_client_info_buf);
    /* server/main.c: ClientInfo.device[MAX_BUFFER_SIZE - 1] = 0 */
    g_client_info_buf[TCSRV_CLIENT_INFO_SIZE - 1u] = 0u;
    dev_len = tc_cstr_len(g_client_info_buf + 4u, TCSRV_MAX_BUFFER_SIZE - 1u);
    if (dev_len == 0u) {
        return TCSRV_INVALID_IDX;
    }
    port_idx = tc_find_device_ptr(g_client_info_buf + 4u, dev_len);
    if (port_idx == TCSRV_INVALID_IDX) {
        return TCSRV_INVALID_IDX;
    }
    return tc_alloc_connection(port_idx, socket_id, flags);
}

TCSRV_EXPORT uint32_t tcsrv_connect_client(uint32_t socket_id, uint32_t dev_len, uint32_t send_backlog) {
    uint32_t port_idx = tc_find_device_ptr(g_device_buf, dev_len);
    if (port_idx == TCSRV_INVALID_IDX) {
        return TCSRV_INVALID_IDX;
    }
    return tc_alloc_connection(port_idx, socket_id, send_backlog);
}

/* server/bridge.c bridge() step: promote pending sockets, handle Events[0..3] */
TCSRV_EXPORT uint32_t tcsrv_bridge_step(uint32_t port_idx) {
    uint32_t i;
    uint32_t promoted = 0u;
    tc_com_port_t *p;
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    p = &g_ports[port_idx];
    if (p->events & (TCSRV_EVT_TERMINATE_SERVICE | TCSRV_EVT_DELETE_PORT)) {
        tc_shutdown_port(port_idx);
        return 0u;
    }
    if (p->events & TCSRV_EVT_NEW_SOCKET) {
        p->events &= ~TCSRV_EVT_NEW_SOCKET;
    }
    g_out_len = 0u;
    g_out_chunks = 0u;
    for (i = 0u; i < TCSRV_MAX_CONNS; i++) {
        if (g_conns[i].in_use && g_conns[i].is_pending && g_conns[i].port_idx == port_idx) {
            if (g_conns[i].flags != 0u) {
                g_out_len = tc_snapshot_buffer_info(p, g_out_buf);
                g_conns[i].bytes_sent += g_out_len;
                g_conns[i].flags = 0u;
            }
            g_conns[i].is_pending = 0u;
            promoted++;
        }
    }
    if (p->events & TCSRV_EVT_COM_READ_COMPLETE) {
        p->events &= ~TCSRV_EVT_COM_READ_COMPLETE;
    }
    return promoted;
}

/* server/bridge.c updateClients(): enqueue COM read bytes and fan out to active connections */
TCSRV_EXPORT uint32_t tcsrv_com_receive(uint32_t port_idx, uint32_t len) {
    uint32_t i;
    uint32_t clients = 0u;
    tc_com_port_t *p;
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    p = &g_ports[port_idx];
    if (p->shutting_down) {
        return 0u;
    }
    if (len == 0u) {
        return 0u;
    }
    if (len > TCSRV_MAX_BUFFER_SIZE) {
        len = TCSRV_MAX_BUFFER_SIZE;
    }
    tc_copy_bytes(p->buffer, g_scratch_buf, len);
    p->bytes_read = len;
    p->wsa_error = TCSRV_STATUS_SUCCESS;
    p->events |= TCSRV_EVT_COM_READ_COMPLETE;
    tc_enqueue_port_buffer(p);
    tc_copy_bytes(g_out_buf, p->buffer, len);
    g_out_len = len;
    g_out_chunks = 1u;
    for (i = 0u; i < TCSRV_MAX_CONNS; i++) {
        if (g_conns[i].in_use && !g_conns[i].is_pending && g_conns[i].port_idx == port_idx) {
            g_conns[i].bytes_sent += len;
            clients++;
        }
    }
    p->broadcast_count += clients;
    return clients;
}

/* server/bridge.c updateComPort(): client -> COM forwarding and close/error cleanup */
TCSRV_EXPORT uint32_t tcsrv_client_send(uint32_t conn_idx, uint32_t len, uint32_t dw_error) {
    tc_connection_t *c;
    tc_com_port_t *p;
    if (conn_idx >= TCSRV_MAX_CONNS || !g_conns[conn_idx].in_use) {
        return 0u;
    }
    c = &g_conns[conn_idx];
    if (c->port_idx >= TCSRV_MAX_PORTS || !g_ports[c->port_idx].in_use) {
        tc_cleanup_socket_internal(conn_idx);
        return 0u;
    }
    p = &g_ports[c->port_idx];
    if ((len == 0u && dw_error == 0u) || p->shutting_down || dw_error != 0u) {
        tc_cleanup_socket_internal(conn_idx);
        return 0u;
    }
    if (len > TCSRV_MAX_BUFFER_SIZE) {
        len = TCSRV_MAX_BUFFER_SIZE;
    }
    tc_copy_bytes(c->buffer, g_scratch_buf, len);
    tc_copy_bytes(p->com_tx_buf, g_scratch_buf, len);
    p->com_tx_len = len;
    c->bytes_recvd += len;
    return len;
}

TCSRV_EXPORT uint32_t tcsrv_get_buffer_info(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        g_out_len = 0u;
        g_out_chunks = 0u;
        return 0u;
    }
    g_out_len = tc_snapshot_buffer_info(&g_ports[port_idx], g_out_buf);
    return g_out_len;
}

TCSRV_EXPORT uint32_t tcsrv_cleanup_socket(uint32_t conn_idx) {
    return tc_cleanup_socket_internal(conn_idx);
}

TCSRV_EXPORT uint32_t tcsrv_get_com_tx_ptr(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return (uint32_t)(uintptr_t)g_ports[port_idx].com_tx_buf;
}

TCSRV_EXPORT uint32_t tcsrv_get_com_tx_len(uint32_t port_idx) {
    if (port_idx >= TCSRV_MAX_PORTS || !g_ports[port_idx].in_use) {
        return 0u;
    }
    return g_ports[port_idx].com_tx_len;
}

TCSRV_EXPORT uint32_t tcsrv_conn_bytes_sent(uint32_t conn_idx) {
    if (conn_idx >= TCSRV_MAX_CONNS || !g_conns[conn_idx].in_use) {
        return 0u;
    }
    return g_conns[conn_idx].bytes_sent;
}

TCSRV_EXPORT uint32_t tcsrv_conn_bytes_recvd(uint32_t conn_idx) {
    if (conn_idx >= TCSRV_MAX_CONNS || !g_conns[conn_idx].in_use) {
        return 0u;
    }
    return g_conns[conn_idx].bytes_recvd;
}

TCSRV_EXPORT uint32_t tcsrv_conn_is_pending(uint32_t conn_idx) {
    if (conn_idx >= TCSRV_MAX_CONNS || !g_conns[conn_idx].in_use) {
        return 0u;
    }
    return g_conns[conn_idx].is_pending;
}

TCSRV_EXPORT uint32_t tcsrv_conn_is_active(uint32_t conn_idx) {
    if (conn_idx >= TCSRV_MAX_CONNS) {
        return 0u;
    }
    return g_conns[conn_idx].in_use;
}
