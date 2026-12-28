/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster Password Utility (cluspw).
 *
 * Real NT 5.1 sources referenced:
 *   base/cluster/utils/cluspw/cluspw.h
 *   base/cluster/utils/cluspw/cluspw.c
 *   base/cluster/utils/cluspw/refrshpw.c
 *   base/cluster/utils/cluspw/service.c
 *   public/sdk/inc/winerror.h
 *   public/sdk/inc/winsvc.h
 *   public/sdk/inc/winnt.h
 *   public/sdk/inc/ntmsv1_0.h
 *   public/sdk/inc/dsgetdc.h
 *   public/sdk/inc/lmaccess.h
 *   public/sdk/inc/ntseapi.h
 *   public/sdk/inc/clusapi.h
 *
 * No heap allocation, no libc, no 64-bit math, no struct copy builtins.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

/* Win32 error codes from public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                        0u
#define ERROR_FILE_NOT_FOUND                 2u
#define ERROR_NOT_ENOUGH_MEMORY              8u
#define ERROR_INVALID_PARAMETER              87u
#define ERROR_INSUFFICIENT_BUFFER            122u
#define ERROR_NO_MORE_ITEMS                  259u
#define ERROR_MR_MID_NOT_FOUND               317u
#define ERROR_PIPE_CONNECTED                 535u
#define ERROR_SERVICE_DOES_NOT_EXIST         1060u
#define ERROR_NO_SUCH_DOMAIN                 1355u
#define ERROR_CLUSTER_NODE_PAUSED            5070u
#define ERROR_CLUSTER_INCOMPATIBLE_VERSIONS  5075u

/* SCM constants from public/sdk/inc/winsvc.h and winnt.h */
#define SERVICE_NO_CHANGE                    0xffffffffu
#define SERVICE_STOPPED                      0x00000001u
#define SERVICE_START_PENDING                0x00000002u
#define SERVICE_RUNNING                      0x00000004u
#define SERVICE_WIN32_OWN_PROCESS            0x00000010u
#define SERVICE_INTERACTIVE_PROCESS          0x00000100u
#define SERVICE_DEMAND_START                 0x00000003u
#define SERVICE_ERROR_IGNORE                 0x00000000u
#define SERVICE_START                        0x00000010u
#define SERVICE_DELETE_ACCESS                0x00010000u

/* Cluster constants from public/sdk/inc/clusapi.h */
#define NT5_MAJOR_VERSION                    3u
#define CLUSTER_NODE_STATE_UNKNOWN           0xffffffffu
#define CLUSTER_NODE_UP                      0u
#define CLUSTER_NODE_DOWN                    1u
#define CLUSTER_NODE_PAUSED                  2u
#define CLUSTER_NODE_JOINING                 3u

/* DS / Netlogon constants from dsgetdc.h and lmaccess.h */
#define DS_FORCE_REDISCOVERY                 0x00000001u
#define DS_PDC_REQUIRED                      0x00000080u
#define DS_IS_FLAT_NAME                      0x00010000u
#define NETLOGON_CONTROL_REDISCOVER          5u
#define NETLOGON_CONTROL_TC_QUERY            6u

/* LSA / MSV1_0 constants from ntseapi.h and ntmsv1_0.h */
#define SE_TCB_PRIVILEGE                     7u
#define MSV1_0_CHANGE_CACHED_PASSWORD        6u
#define MSV1_0_HEADER_SIZE                   28u /* 32-bit MSV1_0_CHANGEPASSWORD_REQUEST size */

/* cluspw.h constants */
#define MSG_SEVERITY_FATAL                   1u
#define MSG_SEVERITY_INFO                    2u
#define MSG_SEVERITY_VERBOSE                 3u
#define MAX_PIPE_MSG                         512u
#define MSG_TYPE_FINAL_STATUS                1u
#define MSG_TYPE_STRING                      2u
#define MAX_COMPUTERNAME_LEN                 15u

/* Original service.c default wait hint (30 seconds) */
#define CLUSPW_SERVICE_WAIT_HINT_MS          30000u

/* ParseArgs option bitflags matching cluspw.c globals */
#define OPT_RUN_IN_CMD_WINDOW                0x01u /* -c / /c */
#define OPT_UNATTENDED                       0x02u /* -u / /u */
#define OPT_REFRESH_CACHE                    0x04u /* -z / /z */
#define OPT_ATTEMPT_RECOVERY                 0x08u /* -r / /r */
#define OPT_QUIET_OUTPUT                     0x10u /* -q / /q */
#define OPT_VERBOSE_OUTPUT                   0x20u /* -v / /v */

/* Phase bitflags for tracking execution state machine */
#define PHASE_FLAG_DC_CHANGE                 0x01u
#define PHASE_FLAG_CACHE_REFRESH             0x02u
#define PHASE_FLAG_SCM_UPDATE                0x04u

/* Error classification categories */
#define ERR_CLASS_OK                         0u
#define ERR_CLASS_CLI                        1u
#define ERR_CLASS_CLUSTER                    2u
#define ERR_CLASS_SCM                        3u
#define ERR_CLASS_DC                         4u
#define ERR_CLASS_LSA                        5u
#define ERR_CLASS_MEMORY                     6u
#define ERR_CLASS_IO                         7u
#define ERR_CLASS_OTHER                      8u

/* Limits for static buffers */
#define MAX_NODES                            16u
#define MAX_STR_BUF                          128u
#define MAX_CMD_BUF                          512u
#define MAX_OUT_BUF                          1024u
#define MAX_ARGC                             16u

/* Static byte/string helpers (avoid libc / LLVM bulk-mem builtins) */
static void bytes_zero(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static uint32_t cstr_len(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static uint32_t cstr_copy(uint8_t *dst, uint32_t dst_cap, const uint8_t *src) {
    uint32_t i = 0u;
    if (dst_cap == 0u) {
        return 0u;
    }
    while (i + 1u < dst_cap && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
    return i;
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= 'a' && c <= 'z') {
        return (uint8_t)(c - 32u);
    }
    return c;
}

static uint32_t cstr_icmp_n(const uint8_t *a, const uint8_t *b, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        uint8_t ca = ascii_upper(a[i]);
        uint8_t cb = ascii_upper(b[i]);
        if (ca != cb) {
            return (uint32_t)(ca - cb);
        }
        if (ca == 0u) {
            return 0u;
        }
    }
    return 0u;
}

static uint32_t cstr_icmp_full(const uint8_t *a, const uint8_t *b) {
    uint32_t i = 0u;
    while (1) {
        uint8_t ca = ascii_upper(a[i]);
        uint8_t cb = ascii_upper(b[i]);
        if (ca != cb) {
            return (uint32_t)(ca - cb);
        }
        if (ca == 0u) {
            return 0u;
        }
        i++;
    }
}

static uint32_t is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= '0' && c <= '9') ? 1u : 0u;
}

static uint32_t parse_uint(const uint8_t *s, uint32_t *out_ok) {
    uint32_t val = 0u;
    uint32_t i = 0u;
    uint32_t found = 0u;
    while (is_digit(s[i])) {
        found = 1u;
        val = val * 10u + (uint32_t)(s[i] - '0');
        i++;
    }
    if (out_ok) {
        *out_ok = found;
    }
    return val;
}

/* Global static state (mirrors cluspw.c & service.c globals) */
static uint8_t g_cmd_buf[MAX_CMD_BUF];
static uint8_t g_out_buf[MAX_OUT_BUF];
static uint32_t g_out_len;

static uint8_t g_cluster_name[MAX_STR_BUF];
static uint8_t g_old_password[MAX_STR_BUF];
static uint8_t g_new_password[MAX_STR_BUF];
static uint8_t g_domain_name[MAX_STR_BUF];
static uint8_t g_user_name[MAX_STR_BUF];
static uint8_t g_pipe_name[MAX_STR_BUF];
static uint8_t g_local_node_name[MAX_COMPUTERNAME_LEN + 1u];

static uint32_t g_opt_flags;
static uint32_t g_starting_phase;
static uint32_t g_last_status;
static uint32_t g_executed_phases;
static uint32_t g_copied_nodes;
static uint32_t g_refreshed_nodes;
static uint32_t g_scm_updated_nodes;

/* SERVICE_STATUS fields from service.c */
static uint32_t g_svc_type;
static uint32_t g_svc_state;
static uint32_t g_svc_controls_accepted;
static uint32_t g_svc_win32_exit;
static uint32_t g_svc_specific_exit;
static uint32_t g_svc_checkpoint;
static uint32_t g_svc_wait_hint;

/* Cluster node table (mirrors CLUSTER_NODE_DATA list in cluspw.c) */
typedef struct {
    uint8_t name[MAX_COMPUTERNAME_LEN + 1u];
    uint32_t state;
    uint32_t service_state;
    uint32_t password_svc_type;
    uint32_t scm_updated;
    uint32_t cache_refreshed;
    uint32_t binary_copied;
} node_entry_t;

static node_entry_t g_nodes[MAX_NODES];
static uint32_t g_node_count;

/* PIPE_RESULT_MSG serialization buffer (cluspw.h) */
static uint8_t g_pipe_msg_buf[4u + 4u + (MAX_COMPUTERNAME_LEN + 1u) + 4u + MAX_PIPE_MSG];
static uint32_t g_pipe_msg_len;

static void write_u32_le(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xffu);
    p[1] = (uint8_t)((v >> 8u) & 0xffu);
    p[2] = (uint8_t)((v >> 16u) & 0xffu);
    p[3] = (uint8_t)((v >> 24u) & 0xffu);
}

static uint32_t read_u32_le(const uint8_t *p) {
    return ((uint32_t)p[0]) |
           ((uint32_t)p[1] << 8u) |
           ((uint32_t)p[2] << 16u) |
           ((uint32_t)p[3] << 24u);
}

/* Output helper honoring QuietOutput and VerboseOutput from cluspw.c PrintMsg */
static uint32_t should_print_severity(uint32_t severity, uint32_t opt_flags) {
    uint32_t quiet = (opt_flags & OPT_QUIET_OUTPUT) ? 1u : 0u;
    uint32_t verbose = (opt_flags & OPT_VERBOSE_OUTPUT) ? 1u : 0u;
    if (severity == MSG_SEVERITY_FATAL) {
        return 1u;
    }
    if (severity == MSG_SEVERITY_INFO) {
        return quiet ? 0u : 1u;
    }
    if (severity == MSG_SEVERITY_VERBOSE) {
        return (!quiet && verbose) ? 1u : 0u;
    }
    return 0u;
}

static void out_append(const uint8_t *msg) {
    uint32_t i = 0u;
    while (msg[i] != 0u && g_out_len + 1u < MAX_OUT_BUF) {
        g_out_buf[g_out_len++] = msg[i++];
    }
    g_out_buf[g_out_len] = 0u;
}

static void print_msg(uint32_t severity, const uint8_t *msg) {
    if (should_print_severity(severity, g_opt_flags)) {
        out_append(msg);
    }
}

/* Exported buffer getters for host/WASM callers */
__attribute__((export_name("cluspw_cmd_buf_ptr")))
uint8_t *cluspw_cmd_buf_ptr(void) {
    return g_cmd_buf;
}

__attribute__((export_name("cluspw_cmd_buf_cap")))
uint32_t cluspw_cmd_buf_cap(void) {
    return MAX_CMD_BUF;
}

__attribute__((export_name("cluspw_out_buf_ptr")))
const uint8_t *cluspw_out_buf_ptr(void) {
    return g_out_buf;
}

__attribute__((export_name("cluspw_out_len")))
uint32_t cluspw_out_len(void) {
    return g_out_len;
}

__attribute__((export_name("cluspw_pipe_msg_ptr")))
const uint8_t *cluspw_pipe_msg_ptr(void) {
    return g_pipe_msg_buf;
}

__attribute__((export_name("cluspw_pipe_msg_len")))
uint32_t cluspw_pipe_msg_len(void) {
    return g_pipe_msg_len;
}

__attribute__((export_name("cluspw_reset")))
void cluspw_reset(void) {
    uint32_t i;
    bytes_zero(g_cmd_buf, MAX_CMD_BUF);
    bytes_zero(g_out_buf, MAX_OUT_BUF);
    g_out_len = 0u;

    bytes_zero(g_cluster_name, MAX_STR_BUF);
    bytes_zero(g_old_password, MAX_STR_BUF);
    bytes_zero(g_new_password, MAX_STR_BUF);
    bytes_zero(g_domain_name, MAX_STR_BUF);
    bytes_zero(g_user_name, MAX_STR_BUF);
    bytes_zero(g_pipe_name, MAX_STR_BUF);
    bytes_zero(g_local_node_name, MAX_COMPUTERNAME_LEN + 1u);

    g_opt_flags = 0u;
    g_starting_phase = 1u;
    g_last_status = ERROR_SUCCESS;
    g_executed_phases = 0u;
    g_copied_nodes = 0u;
    g_refreshed_nodes = 0u;
    g_scm_updated_nodes = 0u;

    /* service.c default SERVICE_STATUS */
    g_svc_type = SERVICE_WIN32_OWN_PROCESS;
    g_svc_state = SERVICE_RUNNING;
    g_svc_controls_accepted = 0u;
    g_svc_win32_exit = ERROR_SUCCESS;
    g_svc_specific_exit = ERROR_SUCCESS;
    g_svc_checkpoint = 1u;
    g_svc_wait_hint = CLUSPW_SERVICE_WAIT_HINT_MS;

    for (i = 0u; i < MAX_NODES; i++) {
        bytes_zero(g_nodes[i].name, MAX_COMPUTERNAME_LEN + 1u);
        g_nodes[i].state = CLUSTER_NODE_UP;
        g_nodes[i].service_state = SERVICE_STOPPED;
        g_nodes[i].password_svc_type = SERVICE_WIN32_OWN_PROCESS;
        g_nodes[i].scm_updated = 0u;
        g_nodes[i].cache_refreshed = 0u;
        g_nodes[i].binary_copied = 0u;
    }
    g_node_count = 0u;

    bytes_zero(g_pipe_msg_buf, sizeof(g_pipe_msg_buf));
    g_pipe_msg_len = 0u;
}

/*
 * ParseArgs port from cluspw.c (lines 1456-1639).
 * Tokenizes g_cmd_buf in place (whitespace separated, argv[0] is program name).
 * Returns ERROR_SUCCESS or ERROR_INVALID_PARAMETER.
 */
__attribute__((export_name("cluspw_parse_args")))
uint32_t cluspw_parse_args(void) {
    uint8_t work[MAX_CMD_BUF];
    uint8_t *argv[MAX_ARGC];
    uint32_t argc = 0u;
    uint32_t i = 0u;
    uint32_t arg_count;
    uint32_t status = ERROR_SUCCESS;
    uint32_t has_cluster = 0u;
    uint32_t has_old_pw = 0u;
    uint32_t has_new_pw = 0u;

    bytes_zero(g_out_buf, MAX_OUT_BUF);
    g_out_len = 0u;
    bytes_zero(g_cluster_name, MAX_STR_BUF);
    bytes_zero(g_old_password, MAX_STR_BUF);
    bytes_zero(g_new_password, MAX_STR_BUF);
    bytes_zero(g_domain_name, MAX_STR_BUF);
    bytes_zero(g_user_name, MAX_STR_BUF);
    bytes_zero(g_pipe_name, MAX_STR_BUF);
    g_opt_flags = 0u;
    g_starting_phase = 1u;

    for (i = 0u; i + 1u < MAX_CMD_BUF; i++) {
        work[i] = g_cmd_buf[i];
        if (work[i] == 0u) {
            break;
        }
    }
    work[MAX_CMD_BUF - 1u] = 0u;

    i = 0u;
    while (work[i] != 0u && argc < MAX_ARGC) {
        while (is_space(work[i])) {
            i++;
        }
        if (work[i] == 0u) {
            break;
        }
        argv[argc++] = &work[i];
        while (work[i] != 0u && !is_space(work[i])) {
            i++;
        }
        if (work[i] != 0u) {
            work[i++] = 0u;
        }
    }

    if (argc == 0u) {
        print_msg(MSG_SEVERITY_FATAL, (const uint8_t *)"Cluster Name argument is missing\n");
        g_last_status = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    arg_count = argc - 1u;
    for (i = 1u; i < argc; i++) {
        const uint8_t *a = argv[i];
        if (a[0] == '/' || a[0] == '-') {
            uint8_t ch = ascii_upper(a[1]);
            if (ch == 'C') {
                g_opt_flags |= OPT_RUN_IN_CMD_WINDOW;
            } else if (ch == 'U') {
                g_opt_flags |= OPT_UNATTENDED;
            } else if (ch == 'P') {
                if (cstr_icmp_n(a + 1, (const uint8_t *)"phase", 5u) == 0u) {
                    const uint8_t *p = a + 1u;
                    uint32_t ok = 0u;
                    while (*p != 0u && !is_digit(*p)) {
                        p++;
                    }
                    if (*p != 0u) {
                        g_starting_phase = parse_uint(p, &ok);
                    } else if (i + 1u < argc) {
                        i++;
                        arg_count--;
                        g_starting_phase = parse_uint(argv[i], &ok);
                    } else {
                        ok = 0u;
                    }
                    if (!ok || g_starting_phase < 1u || g_starting_phase > 3u) {
                        print_msg(MSG_SEVERITY_FATAL,
                                  (const uint8_t *)"StartingPhase must be between 1 and 3, inclusive\n");
                        g_last_status = ERROR_INVALID_PARAMETER;
                        return ERROR_INVALID_PARAMETER;
                    }
                } else {
                    print_msg(MSG_SEVERITY_FATAL, (const uint8_t *)"Unknown option\n");
                    g_last_status = ERROR_INVALID_PARAMETER;
                    return ERROR_INVALID_PARAMETER;
                }
            } else if (ch == 'Z') {
                g_opt_flags |= OPT_REFRESH_CACHE;
            } else if (ch == 'R') {
                g_opt_flags |= OPT_ATTEMPT_RECOVERY;
            } else if (ch == 'Q') {
                g_opt_flags |= OPT_QUIET_OUTPUT;
            } else if (ch == 'V') {
                g_opt_flags |= OPT_VERBOSE_OUTPUT;
            } else {
                print_msg(MSG_SEVERITY_FATAL, (const uint8_t *)"Unknown option\n");
                g_last_status = ERROR_INVALID_PARAMETER;
                return ERROR_INVALID_PARAMETER;
            }
        } else if (g_opt_flags & OPT_REFRESH_CACHE) {
            /* Mirrors cluspw.c: if (argCount > 4) return ERROR_INVALID_PARAMETER */
            if (arg_count > 4u || i + 3u >= argc) {
                print_msg(MSG_SEVERITY_FATAL,
                          (const uint8_t *)"Not enough args specified for password cache refresh\n");
                g_last_status = ERROR_INVALID_PARAMETER;
                return ERROR_INVALID_PARAMETER;
            }
            cstr_copy(g_domain_name, MAX_STR_BUF, argv[i]);
            cstr_copy(g_user_name, MAX_STR_BUF, argv[i + 1u]);
            cstr_copy(g_new_password, MAX_STR_BUF, argv[i + 2u]);
            cstr_copy(g_pipe_name, MAX_STR_BUF, argv[i + 3u]);
            has_new_pw = 1u;
            break;
        } else if (!has_cluster) {
            /* Accept '.' as the local cluster (leaves ClusterName empty) */
            if (a[0] != '.') {
                cstr_copy(g_cluster_name, MAX_STR_BUF, a);
                has_cluster = 1u;
            } else {
                has_cluster = 0u;
            }
        } else if (!has_old_pw) {
            cstr_copy(g_old_password, MAX_STR_BUF, a);
            has_old_pw = 1u;
        } else if (!has_new_pw) {
            cstr_copy(g_new_password, MAX_STR_BUF, a);
            has_new_pw = 1u;
        } else {
            print_msg(MSG_SEVERITY_FATAL, (const uint8_t *)"Too many arguments specified\n");
            status = ERROR_INVALID_PARAMETER;
            break;
        }

        if (arg_count > 0u) {
            arg_count--;
        }
    }

    if (g_opt_flags & OPT_REFRESH_CACHE) {
        if (!has_new_pw) {
            print_msg(MSG_SEVERITY_FATAL, (const uint8_t *)"Missing password argument for -z\n");
            status = ERROR_INVALID_PARAMETER;
        }
    } else if (g_starting_phase == 1u) {
        if (!has_cluster) {
            print_msg(MSG_SEVERITY_FATAL, (const uint8_t *)"Cluster Name argument is missing\n");
            status = ERROR_INVALID_PARAMETER;
        } else if (!has_old_pw) {
            print_msg(MSG_SEVERITY_FATAL, (const uint8_t *)"Old password argument is missing\n");
            status = ERROR_INVALID_PARAMETER;
        } else if (!has_new_pw) {
            print_msg(MSG_SEVERITY_FATAL, (const uint8_t *)"New password argument is missing\n");
            status = ERROR_INVALID_PARAMETER;
        }
    }

    if ((g_opt_flags & OPT_QUIET_OUTPUT) && (g_opt_flags & OPT_VERBOSE_OUTPUT)) {
        print_msg(MSG_SEVERITY_FATAL,
                  (const uint8_t *)"Quiet and verbose options are mutally exclusive\n");
        status = ERROR_INVALID_PARAMETER;
    }

    g_last_status = status;
    return status;
}

__attribute__((export_name("cluspw_get_opt_flags")))
uint32_t cluspw_get_opt_flags(void) {
    return g_opt_flags;
}

__attribute__((export_name("cluspw_get_starting_phase")))
uint32_t cluspw_get_starting_phase(void) {
    return g_starting_phase;
}

__attribute__((export_name("cluspw_get_last_status")))
uint32_t cluspw_get_last_status(void) {
    return g_last_status;
}

__attribute__((export_name("cluspw_get_executed_phases")))
uint32_t cluspw_get_executed_phases(void) {
    return g_executed_phases;
}

/*
 * Check cluster highest major version matching BuildNodeList in cluspw.c:
 * CLUSTER_GET_MAJOR_VERSION(ver) < NT5_MAJOR_VERSION => ERROR_CLUSTER_INCOMPATIBLE_VERSIONS
 */
__attribute__((export_name("cluspw_check_cluster_version")))
uint32_t cluspw_check_cluster_version(uint32_t cluster_highest_version) {
    uint32_t major = (cluster_highest_version >> 24u) & 0xffu;
    if (major < NT5_MAJOR_VERSION) {
        print_msg(MSG_SEVERITY_FATAL,
                  (const uint8_t *)"All cluster nodes must be running Windows 2000 or later\n");
        return ERROR_CLUSTER_INCOMPATIBLE_VERSIONS;
    }
    return ERROR_SUCCESS;
}

/*
 * Split "DOMAIN\\User" service account string (GetClusterServiceData in cluspw.c).
 * Uses g_cmd_buf as input and stores into g_domain_name / g_user_name.
 */
__attribute__((export_name("cluspw_split_domain_account")))
uint32_t cluspw_split_domain_account(void) {
    uint32_t i = 0u;
    uint32_t slash = 0xffffffffu;
    while (i < MAX_CMD_BUF && g_cmd_buf[i] != 0u) {
        if (g_cmd_buf[i] == '\\') {
            slash = i;
            break;
        }
        i++;
    }
    if (slash == 0xffffffffu || slash == 0u || g_cmd_buf[slash + 1u] == 0u) {
        print_msg(MSG_SEVERITY_FATAL,
                  (const uint8_t *)"Can't find backslash separator in domain account string\n");
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < slash && i + 1u < MAX_STR_BUF; i++) {
        g_domain_name[i] = g_cmd_buf[i];
    }
    g_domain_name[i] = 0u;
    cstr_copy(g_user_name, MAX_STR_BUF, &g_cmd_buf[slash + 1u]);
    return ERROR_SUCCESS;
}

/*
 * Compute SCM CreateService dwServiceType matching GetClusterServiceData in cluspw.c.
 */
__attribute__((export_name("cluspw_service_create_type")))
uint32_t cluspw_service_create_type(uint32_t run_in_cmd_window) {
    uint32_t service_type = SERVICE_WIN32_OWN_PROCESS;
    if (run_in_cmd_window) {
        service_type |= SERVICE_INTERACTIVE_PROCESS;
    }
    return service_type;
}

/*
 * Compute DsGetDcName flags matching CheckDCAvailability in cluspw.c.
 */
__attribute__((export_name("cluspw_dc_query_flags")))
uint32_t cluspw_dc_query_flags(uint32_t retry_after_no_such_domain) {
    uint32_t flags = DS_PDC_REQUIRED | DS_IS_FLAT_NAME;
    if (retry_after_no_such_domain) {
        flags |= DS_FORCE_REDISCOVERY;
    }
    return flags;
}

/*
 * Determine whether node secure channel needs NETLOGON_CONTROL_REDISCOVER.
 * Returns NETLOGON_CONTROL_REDISCOVER (5) if mismatch, else 0.
 */
__attribute__((export_name("cluspw_check_secure_channel")))
uint32_t cluspw_check_secure_channel(const uint8_t *pdc_name, const uint8_t *trusted_dc_name) {
    uint32_t pdc_len = cstr_len(pdc_name, MAX_STR_BUF);
    uint32_t sc_len = cstr_len(trusted_dc_name, MAX_STR_BUF);
    uint32_t cmp_len = (sc_len <= pdc_len) ? sc_len : pdc_len;
    if (cstr_icmp_n(pdc_name, trusted_dc_name, cmp_len) != 0u) {
        return NETLOGON_CONTROL_REDISCOVER;
    }
    return 0u;
}

/*
 * Add a cluster node to the static table (mirrors BuildNodeList in cluspw.c).
 * Rejects ClusterNodePaused with ERROR_CLUSTER_NODE_PAUSED (5070).
 */
__attribute__((export_name("cluspw_add_node")))
uint32_t cluspw_add_node(const uint8_t *name, uint32_t state) {
    if (g_node_count >= MAX_NODES) {
        return ERROR_INSUFFICIENT_BUFFER;
    }
    if (state == CLUSTER_NODE_PAUSED) {
        print_msg(MSG_SEVERITY_FATAL, (const uint8_t *)"No node can be in the paused state\n");
        return ERROR_CLUSTER_NODE_PAUSED;
    }
    if (state == CLUSTER_NODE_STATE_UNKNOWN) {
        return ERROR_INVALID_PARAMETER;
    }
    cstr_copy(g_nodes[g_node_count].name, MAX_COMPUTERNAME_LEN + 1u, name);
    g_nodes[g_node_count].state = state;
    g_nodes[g_node_count].service_state = SERVICE_STOPPED;
    g_nodes[g_node_count].password_svc_type = cluspw_service_create_type(
        (g_opt_flags & OPT_RUN_IN_CMD_WINDOW) ? 1u : 0u);
    g_nodes[g_node_count].scm_updated = 0u;
    g_nodes[g_node_count].cache_refreshed = 0u;
    g_nodes[g_node_count].binary_copied = 0u;
    g_node_count++;
    return ERROR_SUCCESS;
}

__attribute__((export_name("cluspw_get_node_count")))
uint32_t cluspw_get_node_count(void) {
    return g_node_count;
}

__attribute__((export_name("cluspw_get_node_state")))
uint32_t cluspw_get_node_state(uint32_t idx) {
    if (idx >= g_node_count) {
        return CLUSTER_NODE_STATE_UNKNOWN;
    }
    return g_nodes[idx].state;
}

__attribute__((export_name("cluspw_get_node_svc_state")))
uint32_t cluspw_get_node_svc_state(uint32_t idx) {
    if (idx >= g_node_count) {
        return 0u;
    }
    return g_nodes[idx].service_state;
}

__attribute__((export_name("cluspw_get_copied_nodes")))
uint32_t cluspw_get_copied_nodes(void) {
    return g_copied_nodes;
}

__attribute__((export_name("cluspw_get_refreshed_nodes")))
uint32_t cluspw_get_refreshed_nodes(void) {
    return g_refreshed_nodes;
}

__attribute__((export_name("cluspw_get_scm_updated_nodes")))
uint32_t cluspw_get_scm_updated_nodes(void) {
    return g_scm_updated_nodes;
}

/*
 * Execute the 3-phase password change state machine matching wmain in cluspw.c.
 * Note the intentional fallthrough from Phase 1 -> Phase 2 -> Phase 3:
 *   Phase 1: NetUserChangePassword at DC (dc_status parameter)
 *   Phase 2: RefreshPasswordCaches on Up nodes (continues even if broker fails)
 *   Phase 3: ChangePasswordWithSCMs on all nodes (scm_status parameter)
 */
__attribute__((export_name("cluspw_run_phases")))
uint32_t cluspw_run_phases(uint32_t starting_phase, uint32_t dc_status, uint32_t scm_status) {
    uint32_t i;
    uint32_t status = ERROR_SUCCESS;

    if (starting_phase < 1u || starting_phase > 3u) {
        g_last_status = ERROR_INVALID_PARAMETER;
        return ERROR_INVALID_PARAMETER;
    }

    g_starting_phase = starting_phase;
    g_executed_phases = 0u;
    g_copied_nodes = 0u;
    g_refreshed_nodes = 0u;
    g_scm_updated_nodes = 0u;

    /* CopyNodeApplication runs only when StartingPhase != 3 (cluspw.c:1808) */
    if (starting_phase != 3u) {
        print_msg(MSG_SEVERITY_INFO,
                  (const uint8_t *)"Copying cache refresh utility to cluster nodes\n");
        for (i = 0u; i < g_node_count; i++) {
            if (g_nodes[i].state == CLUSTER_NODE_UP) {
                g_nodes[i].binary_copied = 1u;
                g_copied_nodes++;
            }
        }
    }

    switch (starting_phase) {
    case 1u:
        print_msg(MSG_SEVERITY_INFO, (const uint8_t *)"Phase 1: Changing password at DC\n");
        g_executed_phases |= PHASE_FLAG_DC_CHANGE;
        if (dc_status != ERROR_SUCCESS) {
            print_msg(MSG_SEVERITY_FATAL,
                      (const uint8_t *)"Couldn't change the password at the domain controller\n");
            status = dc_status;
            break;
        }
        /* fall through to Phase 2 */
    case 2u:
        print_msg(MSG_SEVERITY_INFO,
                  (const uint8_t *)"Phase 2: Refreshing password cache on each cluster node.\n");
        g_executed_phases |= PHASE_FLAG_CACHE_REFRESH;
        for (i = 0u; i < g_node_count; i++) {
            if (g_nodes[i].state == CLUSTER_NODE_UP) {
                g_nodes[i].service_state = SERVICE_START_PENDING;
                g_nodes[i].cache_refreshed = 1u;
                g_refreshed_nodes++;
            }
        }
        /* fall through to Phase 3 */
    case 3u:
        print_msg(MSG_SEVERITY_INFO,
                  (const uint8_t *)"Phase 3: Updating password with Service Controller on each cluster node.\n");
        g_executed_phases |= PHASE_FLAG_SCM_UPDATE;
        if (scm_status != ERROR_SUCCESS) {
            print_msg(MSG_SEVERITY_FATAL,
                      (const uint8_t *)"Problem changing password with node service controller\n");
            status = scm_status;
            break;
        }
        for (i = 0u; i < g_node_count; i++) {
            g_nodes[i].scm_updated = 1u;
            g_scm_updated_nodes++;
        }
        break;
    default:
        status = ERROR_INVALID_PARAMETER;
        break;
    }

    g_last_status = status;
    return status;
}

/*
 * refrshpw.c: compute MSV1_0_CHANGEPASSWORD_REQUEST allocation size in bytes.
 * Matches:
 *   sizeof(MSV1_0_CHANGEPASSWORD_REQUEST) +
 *   (wcslen(AccountName) + wcslen(DomainName) + wcslen(NewPassword) + 3) * sizeof(WCHAR)
 */
__attribute__((export_name("cluspw_calc_lsa_request_size")))
uint32_t cluspw_calc_lsa_request_size(uint32_t account_chars,
                                      uint32_t domain_chars,
                                      uint32_t password_chars) {
    uint32_t total_chars = account_chars + domain_chars + password_chars + 3u;
    return MSV1_0_HEADER_SIZE + (total_chars * 2u);
}

/*
 * refrshpw.c: choose LSA connection mode after RtlAdjustPrivilege(SE_TCB_PRIVILEGE).
 * Returns 1 if LsaRegisterLogonProcess (Trusted), 0 if LsaConnectUntrusted.
 */
__attribute__((export_name("cluspw_lsa_trusted_mode")))
uint32_t cluspw_lsa_trusted_mode(uint32_t tcb_ntstatus) {
    /* NT_SUCCESS(Status) is ((NTSTATUS)(Status) >= 0), i.e., high bit clear */
    return ((tcb_ntstatus & 0x80000000u) == 0u) ? 1u : 0u;
}

/*
 * refrshpw.c: combine LSA call Status and SubStatus matching ChangeCachedPassword.
 */
__attribute__((export_name("cluspw_lsa_combine_status")))
uint32_t cluspw_lsa_combine_status(uint32_t status, uint32_t sub_status) {
    uint32_t s_ok = ((status & 0x80000000u) == 0u) ? 1u : 0u;
    uint32_t sub_ok = ((sub_status & 0x80000000u) == 0u) ? 1u : 0u;
    if (!s_ok || !sub_ok) {
        if (status == 0u) {
            return sub_status;
        }
    }
    return status;
}

/*
 * refrshpw.c: fallback rule when RtlNtStatusToDosError returns ERROR_MR_MID_NOT_FOUND.
 */
__attribute__((export_name("cluspw_map_dos_fallback")))
uint32_t cluspw_map_dos_fallback(uint32_t win_error, uint32_t nt_status) {
    if (win_error == ERROR_MR_MID_NOT_FOUND) {
        return nt_status;
    }
    return win_error;
}

/*
 * service.c: serialize a PIPE_RESULT_MSG into g_pipe_msg_buf.
 */
__attribute__((export_name("cluspw_build_pipe_msg")))
uint32_t cluspw_build_pipe_msg(uint32_t msg_type,
                               uint32_t status,
                               uint32_t severity,
                               const uint8_t *node_name,
                               const uint8_t *msg_text) {
    uint32_t off = 0u;
    bytes_zero(g_pipe_msg_buf, sizeof(g_pipe_msg_buf));
    write_u32_le(&g_pipe_msg_buf[off], msg_type);
    off += 4u;
    write_u32_le(&g_pipe_msg_buf[off], status);
    off += 4u;
    cstr_copy(&g_pipe_msg_buf[off], MAX_COMPUTERNAME_LEN + 1u, node_name);
    off += MAX_COMPUTERNAME_LEN + 1u;
    write_u32_le(&g_pipe_msg_buf[off], severity);
    off += 4u;
    if (msg_text) {
        cstr_copy(&g_pipe_msg_buf[off], MAX_PIPE_MSG, msg_text);
    }
    off += MAX_PIPE_MSG;
    g_pipe_msg_len = off;
    return off;
}

/*
 * service.c: transition ServiceStatus to SERVICE_STOPPED on cleanup.
 */
__attribute__((export_name("cluspw_service_stop")))
uint32_t cluspw_service_stop(uint32_t exit_code) {
    g_svc_state = SERVICE_STOPPED;
    g_svc_win32_exit = exit_code;
    return g_svc_state;
}

__attribute__((export_name("cluspw_get_svc_state")))
uint32_t cluspw_get_svc_state(void) {
    return g_svc_state;
}

__attribute__((export_name("cluspw_get_svc_exit_code")))
uint32_t cluspw_get_svc_exit_code(void) {
    return g_svc_win32_exit;
}

__attribute__((export_name("cluspw_get_svc_wait_hint")))
uint32_t cluspw_get_svc_wait_hint(void) {
    return g_svc_wait_hint;
}

/*
 * Check if argv[0] basename matches CLUWPW_SERVICE_BINARY_NAME ("cluspwsvc.exe").
 * Mirrors wmain in cluspw.c:1718-1731.
 */
__attribute__((export_name("cluspw_is_service_binary_name")))
uint32_t cluspw_is_service_binary_name(const uint8_t *path) {
    uint32_t i = 0u;
    uint32_t start = 0u;
    while (path[i] != 0u) {
        if (path[i] == '\\' || path[i] == '/') {
            start = i + 1u;
        }
        i++;
    }
    return (cstr_icmp_full(&path[start], (const uint8_t *)"cluspwsvc.exe") == 0u) ? 1u : 0u;
}

/*
 * Classify NT 5.1 cluspw error / exit codes into subsystems.
 */
__attribute__((export_name("cluspw_classify_error")))
uint32_t cluspw_classify_error(uint32_t code) {
    if (code == ERROR_SUCCESS) {
        return ERR_CLASS_OK;
    }
    if (code == ERROR_INVALID_PARAMETER) {
        return ERR_CLASS_CLI;
    }
    if (code == ERROR_CLUSTER_NODE_PAUSED || code == ERROR_CLUSTER_INCOMPATIBLE_VERSIONS) {
        return ERR_CLASS_CLUSTER;
    }
    if (code == ERROR_SERVICE_DOES_NOT_EXIST) {
        return ERR_CLASS_SCM;
    }
    if (code == ERROR_NO_SUCH_DOMAIN) {
        return ERR_CLASS_DC;
    }
    if (code == ERROR_NOT_ENOUGH_MEMORY || code == ERROR_INSUFFICIENT_BUFFER) {
        return ERR_CLASS_MEMORY;
    }
    if (code == ERROR_FILE_NOT_FOUND || code == ERROR_PIPE_CONNECTED || code == ERROR_NO_MORE_ITEMS) {
        return ERR_CLASS_IO;
    }
    if ((code & 0x80000000u) != 0u) {
        return ERR_CLASS_LSA;
    }
    return ERR_CLASS_OTHER;
}

/*
 * Expose key protocol/privilege constants for verification.
 */
__attribute__((export_name("cluspw_get_const")))
uint32_t cluspw_get_const(uint32_t which) {
    switch (which) {
    case 0u: return SE_TCB_PRIVILEGE;
    case 1u: return MSV1_0_CHANGE_CACHED_PASSWORD;
    case 2u: return NT5_MAJOR_VERSION;
    case 3u: return SERVICE_WIN32_OWN_PROCESS;
    case 4u: return SERVICE_INTERACTIVE_PROCESS;
    case 5u: return SERVICE_DEMAND_START;
    case 6u: return SERVICE_ERROR_IGNORE;
    case 7u: return DS_PDC_REQUIRED | DS_IS_FLAT_NAME;
    case 8u: return DS_FORCE_REDISCOVERY | DS_PDC_REQUIRED | DS_IS_FLAT_NAME;
    case 9u: return NETLOGON_CONTROL_TC_QUERY;
    case 10u: return NETLOGON_CONTROL_REDISCOVER;
    case 11u: return MAX_PIPE_MSG;
    case 12u: return MSG_TYPE_FINAL_STATUS;
    case 13u: return MSG_TYPE_STRING;
    case 14u: return CLUSPW_SERVICE_WAIT_HINT_MS;
    default: return 0u;
    }
}

/* Keep read_u32_le referenced via exported helper for PIPE_RESULT_MSG inspection */
__attribute__((export_name("cluspw_pipe_msg_read_u32")))
uint32_t cluspw_pipe_msg_read_u32(uint32_t offset) {
    if (offset + 4u > sizeof(g_pipe_msg_buf)) {
        return 0u;
    }
    return read_u32_le(&g_pipe_msg_buf[offset]);
}
