/*
 * Standalone freestanding C->WASM port of NT 5.1 Cluster Generic Service Resource DLL.
 *
 * Sources ported from /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/resdll/gensvc/:
 *   - gensvc.c (GenSvcInit, GenSvcDllEntryPoint, GenSvcResourcePrivateProperties,
 *               GenSvcOpen, GenSvcOnline, GenSvcOnlineThread, GenSvcOffline,
 *               GenSvcOfflineThread, GenSvcTerminate, GenSvcClose, VerifyService,
 *               GenSvcIsAlive, GenSvcLooksAlive, wparse_cmdline,
 *               GenSvcResourceControl, GenSvcResourceTypeControl,
 *               GenSvcGetPrivateResProperties, GenSvcValidatePrivateResProperties,
 *               GenSvcSetPrivateResProperties, GenSvcInvalidGenericServiceCheck,
 *               GenSvcIsValidService)
 *
 * Real constants verified from:
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/clusapi.h
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/resapi.h
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/winsvc.h
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/winnt.h
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/winerror.h
 *   - /home/dev/src/NT5.1/Source/XPSP1/NT/base/cluster/inc/clusudef.h
 *
 * Freestanding constraints: no libc, no heap, no struct assignment copies (byte loops only),
 * no 64-bit integer arithmetic, 0 WASM imports.
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef signed int int32_t;

#define EXPORT __attribute__((visibility("default")))

/* Win32 error codes from public/sdk/inc/winerror.h */
#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_FUNCTION          1u
#define ERROR_FILE_NOT_FOUND            2u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_INVALID_DATA              13u
#define ERROR_NOT_SUPPORTED             50u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_INSUFFICIENT_BUFFER       122u
#define ERROR_MORE_DATA                 234u
#define ERROR_IO_PENDING                997u
#define ERROR_SERVICE_ALREADY_RUNNING   1056u
#define ERROR_SERVICE_DISABLED          1058u
#define ERROR_SERVICE_NOT_ACTIVE        1062u
#define ERROR_EXCEPTION_IN_SERVICE      1064u
#define ERROR_PROCESS_ABORTED           1067u
#define ERROR_SHUTDOWN_IN_PROGRESS      1115u
#define ERROR_DEPENDENCY_NOT_FOUND      5002u
#define ERROR_RESOURCE_NOT_FOUND        5007u
#define ERROR_OBJECT_ALREADY_EXISTS     5010u
#define ERROR_RESOURCE_PROPERTIES_STORED 5024u

/* SCM constants from public/sdk/inc/winsvc.h and winnt.h */
#define SERVICE_CONTROL_STOP            0x00000001u
#define SERVICE_CONTROL_INTERROGATE     0x00000004u

#define SERVICE_STOPPED                 0x00000001u
#define SERVICE_START_PENDING           0x00000002u
#define SERVICE_STOP_PENDING            0x00000003u
#define SERVICE_RUNNING                 0x00000004u
#define SERVICE_CONTINUE_PENDING        0x00000005u
#define SERVICE_PAUSE_PENDING           0x00000006u
#define SERVICE_PAUSED                  0x00000007u

#define SERVICE_AUTO_START              0x00000002u
#define SERVICE_DEMAND_START            0x00000003u
#define SERVICE_DISABLED                0x00000004u

#define SERVICE_RUNS_IN_SYSTEM_PROCESS  0x00000001u

/* SC_ACTION_TYPE from public/sdk/inc/winsvc.h */
#define SC_ACTION_NONE                  0u
#define SC_ACTION_RESTART               1u
#define SC_ACTION_REBOOT                2u
#define SC_ACTION_RUN_COMMAND           3u

/* Cluster property format / flags from clusapi.h and resapi.h */
#define CLUSPROP_FORMAT_UNKNOWN         0u
#define CLUSPROP_FORMAT_BINARY          1u
#define CLUSPROP_FORMAT_DWORD           2u
#define CLUSPROP_FORMAT_SZ              3u
#define RESUTIL_PROPITEM_REQUIRED       0x00000002u

/* Cluster resource states matching CLUSTER_RESOURCE_STATE */
#define CLUSTER_RESOURCE_INHERITED       0u
#define CLUSTER_RESOURCE_INITIALIZING    1u
#define CLUSTER_RESOURCE_ONLINE          2u
#define CLUSTER_RESOURCE_OFFLINE         3u
#define CLUSTER_RESOURCE_FAILED          4u
#define CLUSTER_RESOURCE_ONLINE_PENDING  129u
#define CLUSTER_RESOURCE_OFFLINE_PENDING 130u

/*
 * Cluster control code builder from public/sdk/inc/clusapi.h:
 *   CLUS_OBJECT_RESOURCE = 1, CLUS_OBJECT_RESOURCE_TYPE = 2
 *   CLUS_ACCESS_ANY = 0, CLUS_ACCESS_READ = 1, CLUS_ACCESS_WRITE = 2
 *   CLUS_NO_MODIFY = 0, CLUS_MODIFY = 1
 *   CLUSCTL_OBJECT_SHIFT = 24, CLCTL_MODIFY_SHIFT = 22, CLUSCTL_FUNCTION_SHIFT = 2
 */
#define CLCTL_EXTERNAL_CODE(fn, access, modify) \
    (((uint32_t)(access)) | (((uint32_t)(fn)) << 2u) | (((uint32_t)(modify)) << 22u))
#define CLUSCTL_RESOURCE_CODE(fn)      ((1u << 24u) | (fn))
#define CLUSCTL_RESOURCE_TYPE_CODE(fn) ((2u << 24u) | (fn))

#define CLUSCTL_RESOURCE_UNKNOWN \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(0u, 0u, 0u))
#define CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(30u, 1u, 0u))
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(32u, 1u, 0u))
#define CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(33u, 2u, 1u))
#define CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(34u, 1u, 0u))
#define CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS \
    CLUSCTL_RESOURCE_CODE(CLCTL_EXTERNAL_CODE(35u, 1u, 0u))

#define CLUSCTL_RESOURCE_TYPE_UNKNOWN \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(0u, 0u, 0u))
#define CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(30u, 1u, 0u))
#define CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS \
    CLUSCTL_RESOURCE_TYPE_CODE(CLCTL_EXTERNAL_CODE(36u, 1u, 0u))

/* Constants from base/cluster/resdll/gensvc/gensvc.c */
#define PARAM_MIN__USENETWORKNAME       0u
#define PARAM_MAX__USENETWORKNAME       1u
#define PARAM_DEFAULT__USENETWORKNAME   0u

#define GENSVC_ONLINE_RETRY_COUNT       2400u /* gensvc.c line 219: 10 min max */
#define GENSVC_ONLINE_RETRY_TICK_MS     250u  /* gensvc.c line 220: 250 msec */
#define GENSVC_OFFLINE_RETRY_COUNT      2000u /* gensvc.c line 1179: 10 min max */
#define GENSVC_OFFLINE_RETRY_TICK_MS    300u  /* gensvc.c line 1175: 300 msec */
#define GENSVC_TERMINATE_RETRY_COUNT    100u  /* gensvc.c line 1020: 100 retries */
#define GENSVC_TERMINATE_RETRY_TICK_MS  300u  /* gensvc.c line 1022: 300 msec */
#define GENSVC_MAX_KEY_NAME_BYTES       2048u /* gensvc.c line 2317: WCHAR serviceKeyName[2048] */
#define GENSVC_SERVICES_ROOT_BYTES      68u   /* sizeof(L"SYSTEM\\CurrentControlSet\\Services\\") */

#define GENSVC_MAX_NAME_LEN             64u
#define GENSVC_MAX_ARGS_LEN             256u
#define GENSVC_MAX_PARSED_ARGS          16u
#define GENSVC_MAX_RESOURCES            16u
#define GENSVC_MAX_SCM_SERVICES         16u
#define GENSVC_MAX_DEPS_PER_SVC         4u
#define GENSVC_MAX_FAILURE_ACTIONS      4u
#define GENSVC_MAX_DEP_DEPTH            8u
#define GENSVC_IO_BUF_SIZE              1024u

/* Property item descriptor matching GenSvcResourcePrivateProperties in gensvc.c */
typedef struct _GENSVC_PROP_ITEM {
    const char *name;
    uint32_t format;
    uint32_t default_val;
    uint32_t min_val;
    uint32_t max_val;
    uint32_t flags;
} GENSVC_PROP_ITEM;

static const GENSVC_PROP_ITEM g_gensvc_props[3] = {
    { "ServiceName",       CLUSPROP_FORMAT_SZ,    0u, 0u, 0u, RESUTIL_PROPITEM_REQUIRED },
    { "StartupParameters", CLUSPROP_FORMAT_SZ,    0u, 0u, 0u, 0u },
    { "UseNetworkName",    CLUSPROP_FORMAT_DWORD, PARAM_DEFAULT__USENETWORKNAME,
                                                  PARAM_MIN__USENETWORKNAME,
                                                  PARAM_MAX__USENETWORKNAME, 0u }
};

/* GENSVC_PARAMS from gensvc.c lines 44-48 */
typedef struct _GENSVC_PARAMS {
    uint8_t service_name[GENSVC_MAX_NAME_LEN];
    uint8_t startup_parameters[GENSVC_MAX_ARGS_LEN];
    uint32_t use_network_name;
} GENSVC_PARAMS;

/* Simulated SCM service entry for deterministic offline/online/validation logic */
typedef struct _SCM_SERVICE {
    uint8_t in_use;
    uint8_t name[GENSVC_MAX_NAME_LEN];
    uint32_t start_type;
    uint32_t current_state;
    uint32_t service_flags;
    uint32_t win32_exit_code;
    uint32_t service_specific_exit_code;
    uint32_t process_id;
    uint32_t failure_action_count;
    uint32_t failure_actions[GENSVC_MAX_FAILURE_ACTIONS];
    uint32_t dep_count;
    uint8_t depend_on[GENSVC_MAX_DEPS_PER_SVC][GENSVC_MAX_NAME_LEN];
    uint32_t last_start_arg_count;
    uint8_t last_env_uses_netname;
    uint32_t start_pending_polls_left;
    uint32_t stop_pending_polls_left;
    uint32_t shutdown_in_progress;
} SCM_SERVICE;

/* GENSVC_RESOURCE from gensvc.c lines 50-61 */
typedef struct _GENSVC_RESOURCE {
    uint8_t in_use;
    uint8_t has_sem;
    uint8_t online;
    uint8_t has_netname_dep;
    GENSVC_PARAMS params;
    uint32_t service_index; /* 0xFFFFFFFFu when ServiceHandle == NULL */
    uint32_t resource_state;
    uint32_t check_point;
    uint32_t dw_service_pid;
    uint32_t last_error;
    uint32_t last_status;
    uint32_t last_arg_count;
    uint32_t last_arg_chars;
    uint32_t last_control_count;
} GENSVC_RESOURCE;

/* Static module state */
static uint32_t g_initialized = 0u;
static uint32_t g_sc_open = 0u;
static uint32_t g_last_error = ERROR_SUCCESS;
static GENSVC_RESOURCE g_resources[GENSVC_MAX_RESOURCES];
static SCM_SERVICE g_services[GENSVC_MAX_SCM_SERVICES];
static uint8_t g_io_buf[GENSVC_IO_BUF_SIZE];
static uint8_t g_parsed_args[GENSVC_MAX_ARGS_LEN];
static uint32_t g_parsed_offsets[GENSVC_MAX_PARSED_ARGS];

/* Freestanding byte/string helpers (no libc, no struct copy builtins) */
static void zero_bytes(uint8_t *dst, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = 0u;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t n) {
    uint32_t i;
    for (i = 0u; i < n; i++) {
        dst[i] = src[i];
    }
}

static uint32_t str_len_max(const uint8_t *s, uint32_t max_len) {
    uint32_t i = 0u;
    while (i < max_len && s[i] != 0u) {
        i++;
    }
    return i;
}

static uint8_t to_lower_ascii(uint8_t c) {
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static uint32_t str_eq_ci(const uint8_t *a, const uint8_t *b, uint32_t max_len) {
    uint32_t i;
    for (i = 0u; i < max_len; i++) {
        uint8_t ca = to_lower_ascii(a[i]);
        uint8_t cb = to_lower_ascii(b[i]);
        if (ca != cb) {
            return 0u;
        }
        if (ca == 0u) {
            return 1u;
        }
    }
    return 1u;
}

static uint32_t str_eq_ci_cstr(const uint8_t *a, const char *b, uint32_t max_len) {
    uint32_t i;
    for (i = 0u; i < max_len; i++) {
        uint8_t ca = to_lower_ascii(a[i]);
        uint8_t cb = to_lower_ascii((uint8_t)b[i]);
        if (ca != cb) {
            return 0u;
        }
        if (ca == 0u) {
            return 1u;
        }
    }
    return b[max_len] == '\0' ? 1u : 0u;
}

static void str_copy_bounded(uint8_t *dst, const uint8_t *src, uint32_t dst_cap) {
    uint32_t i = 0u;
    if (dst_cap == 0u) {
        return;
    }
    while (i + 1u < dst_cap && src[i] != 0u) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0u;
}

static void cstr_copy_bounded(uint8_t *dst, const char *src, uint32_t dst_cap) {
    uint32_t i = 0u;
    if (dst_cap == 0u) {
        return;
    }
    while (i + 1u < dst_cap && src[i] != '\0') {
        dst[i] = (uint8_t)src[i];
        i++;
    }
    dst[i] = 0u;
}

static uint32_t find_service_by_name(const uint8_t *name) {
    uint32_t i;
    if (name == 0 || name[0] == 0u) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i < GENSVC_MAX_SCM_SERVICES; i++) {
        if (g_services[i].in_use && str_eq_ci(g_services[i].name, name, GENSVC_MAX_NAME_LEN)) {
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

static uint32_t has_duplicate_sem(uint32_t self_idx, const uint8_t *svc_name) {
    uint32_t i;
    for (i = 0u; i < GENSVC_MAX_RESOURCES; i++) {
        if (i == self_idx) {
            continue;
        }
        if (g_resources[i].in_use && g_resources[i].has_sem) {
            if (str_eq_ci(g_resources[i].params.service_name, svc_name, GENSVC_MAX_NAME_LEN)) {
                return 1u;
            }
        }
    }
    return 0u;
}

static uint32_t append_cstr(uint8_t *out, uint32_t out_cap, uint32_t pos, const char *s) {
    uint32_t i = 0u;
    while (s[i] != '\0') {
        if (pos < out_cap) {
            out[pos] = (uint8_t)s[i];
        }
        pos++;
        i++;
    }
    if (pos < out_cap) {
        out[pos] = 0u;
    }
    pos++;
    return pos;
}

static void write_u32_le(uint8_t *dst, uint32_t val) {
    dst[0] = (uint8_t)(val & 0xFFu);
    dst[1] = (uint8_t)((val >> 8u) & 0xFFu);
    dst[2] = (uint8_t)((val >> 16u) & 0xFFu);
    dst[3] = (uint8_t)((val >> 24u) & 0xFFu);
}

/*
 * Exact port of wparse_cmdline from gensvc.c lines 1595-1695.
 * Rules:
 *   - 2N backslashes + "  => N backslashes and begin/end quote
 *   - 2N+1 backslashes + " => N backslashes + literal "
 *   - N backslashes (not before ") => N backslashes
 *   - Doubled quote "" inside quoted string => literal "
 */
static void parse_cmdline_internal(
    const uint8_t *cmdstart,
    uint32_t max_len,
    uint8_t *args_out,
    uint32_t args_cap,
    uint32_t *arg_offsets,
    uint32_t max_args,
    uint32_t *out_numargs,
    uint32_t *out_numchars
) {
    uint32_t p = 0u;
    uint32_t out_pos = 0u;
    uint32_t numargs = 0u;
    uint32_t numchars = 0u;
    uint32_t inquote = 0u;

    for (;;) {
        while (p < max_len && (cmdstart[p] == ' ' || cmdstart[p] == '\t')) {
            p++;
        }
        if (p >= max_len || cmdstart[p] == 0u) {
            break;
        }

        if (arg_offsets != 0 && numargs < max_args) {
            arg_offsets[numargs] = out_pos;
        }
        numargs++;

        for (;;) {
            uint32_t copychar = 1u;
            uint32_t numslash = 0u;

            while (p < max_len && cmdstart[p] == '\\') {
                p++;
                numslash++;
            }

            if (p < max_len && cmdstart[p] == '"') {
                if ((numslash & 1u) == 0u) {
                    if (inquote) {
                        if (p + 1u < max_len && cmdstart[p + 1u] == '"') {
                            p++;
                        } else {
                            copychar = 0u;
                        }
                    } else {
                        copychar = 0u;
                    }
                    inquote = inquote ? 0u : 1u;
                }
                numslash >>= 1u;
            }

            while (numslash > 0u) {
                if (args_out != 0 && out_pos < args_cap) {
                    args_out[out_pos] = '\\';
                }
                out_pos++;
                numchars++;
                numslash--;
            }

            if (p >= max_len || cmdstart[p] == 0u ||
                (!inquote && (cmdstart[p] == ' ' || cmdstart[p] == '\t'))) {
                break;
            }

            if (copychar) {
                if (args_out != 0 && out_pos < args_cap) {
                    args_out[out_pos] = cmdstart[p];
                }
                out_pos++;
                numchars++;
            }
            p++;
        }

        if (args_out != 0 && out_pos < args_cap) {
            args_out[out_pos] = 0u;
        }
        out_pos++;
        numchars++;
    }

    *out_numargs = numargs;
    *out_numchars = numchars;
}

/*
 * Recursive dependency check matching GenSvcInvalidGenericServiceCheck
 * (gensvc.c lines 2292-2485).
 * Rejects ClusSvc itself and any service upon which ClusSvc depends directly or indirectly.
 */
static uint32_t invalid_generic_service_check(
    const uint8_t *service_name,
    uint32_t root_svc_idx,
    uint32_t depth
) {
    uint32_t i;
    uint32_t cur_idx = root_svc_idx;

    if (depth > GENSVC_MAX_DEP_DEPTH) {
        return ERROR_SUCCESS;
    }

    if (cur_idx == 0xFFFFFFFFu) {
        if (str_eq_ci_cstr(service_name, "ClusSvc", GENSVC_MAX_NAME_LEN)) {
            return ERROR_NOT_SUPPORTED;
        }
        cur_idx = find_service_by_name((const uint8_t *)"ClusSvc");
        if (cur_idx == 0xFFFFFFFFu) {
            return ERROR_FILE_NOT_FOUND;
        }
    }

    for (i = 0u; i < g_services[cur_idx].dep_count; i++) {
        const uint8_t *dep_name = g_services[cur_idx].depend_on[i];
        uint32_t dep_len;
        uint32_t dep_idx;

        if (dep_name[0] == 0u) {
            return ERROR_SUCCESS;
        }

        if (str_eq_ci(service_name, dep_name, GENSVC_MAX_NAME_LEN)) {
            return ERROR_NOT_SUPPORTED;
        }

        dep_len = str_len_max(service_name, GENSVC_MAX_NAME_LEN);
        if ((dep_len * 2u) + GENSVC_SERVICES_ROOT_BYTES > GENSVC_MAX_KEY_NAME_BYTES) {
            return ERROR_NOT_ENOUGH_MEMORY;
        }

        dep_idx = find_service_by_name(dep_name);
        if (dep_idx == 0xFFFFFFFFu) {
            /* gensvc.c line 2445: ignore missing dependency registry keys */
            continue;
        }

        {
            uint32_t status = invalid_generic_service_check(service_name, dep_idx, depth + 1u);
            if (status != ERROR_SUCCESS) {
                return status;
            }
        }
    }

    return ERROR_SUCCESS;
}

/* GenSvcIsValidService (gensvc.c lines 2491-2561) */
static uint32_t is_valid_service(const uint8_t *service_name) {
    uint32_t svc_idx;

    if (!g_sc_open) {
        g_sc_open = 1u;
    }

    svc_idx = find_service_by_name(service_name);
    if (svc_idx == 0xFFFFFFFFu) {
        return ERROR_FILE_NOT_FOUND;
    }

    return invalid_generic_service_check(service_name, 0xFFFFFFFFu, 0u);
}

/* VerifyService (gensvc.c lines 1344-1410) */
static uint32_t verify_service(uint32_t resid, uint32_t is_alive_flag) {
    GENSVC_RESOURCE *res;
    uint32_t svc_idx;
    uint32_t state;

    (void)is_alive_flag;

    if (resid == 0u || resid > GENSVC_MAX_RESOURCES) {
        return 0u;
    }
    res = &g_resources[resid - 1u];
    if (!res->in_use) {
        return 0u;
    }

    svc_idx = res->service_index;
    if (svc_idx == 0xFFFFFFFFu || svc_idx >= GENSVC_MAX_SCM_SERVICES || !g_services[svc_idx].in_use) {
        return 0u;
    }

    state = g_services[svc_idx].current_state;
    if (state != SERVICE_RUNNING && state != SERVICE_START_PENDING) {
        return 0u;
    }
    return 1u;
}

/* GenSvcTerminate (gensvc.c lines 942-1122) */
static void terminate_internal(GENSVC_RESOURCE *res) {
    uint32_t svc_idx = res->service_index;

    if (svc_idx != 0xFFFFFFFFu && svc_idx < GENSVC_MAX_SCM_SERVICES && g_services[svc_idx].in_use) {
        SCM_SERVICE *svc = &g_services[svc_idx];
        uint32_t retry = GENSVC_TERMINATE_RETRY_COUNT;
        uint32_t did_stop = 0u;

        while (retry > 0u) {
            retry--;

            if (svc->shutdown_in_progress) {
                /* gensvc.c line 1068: skip SCM control requests during shutdown */
                break;
            }

            if (svc->current_state == SERVICE_STOPPED) {
                res->online = 0u;
                res->dw_service_pid = 0u;
                break;
            }

            if (!did_stop) {
                did_stop = 1u;
                if (svc->stop_pending_polls_left > 0u) {
                    svc->current_state = SERVICE_STOP_PENDING;
                } else {
                    svc->current_state = SERVICE_STOPPED;
                    res->online = 0u;
                    res->dw_service_pid = 0u;
                    break;
                }
            } else {
                if (svc->stop_pending_polls_left > 0u) {
                    svc->stop_pending_polls_left--;
                    if (svc->stop_pending_polls_left == 0u) {
                        svc->current_state = SERVICE_STOPPED;
                        res->online = 0u;
                        res->dw_service_pid = 0u;
                        break;
                    }
                } else {
                    svc->current_state = SERVICE_STOPPED;
                    res->online = 0u;
                    res->dw_service_pid = 0u;
                    break;
                }
            }
        }

        if (res->dw_service_pid != 0u) {
            /* Forceful termination of non-system process PID */
            svc->current_state = SERVICE_STOPPED;
            svc->process_id = 0u;
        }

        res->service_index = 0xFFFFFFFFu;
        res->dw_service_pid = 0u;
    }

    res->online = 0u;
    res->resource_state = CLUSTER_RESOURCE_OFFLINE;
}

/* ---------- Exported API ---------- */

EXPORT uint32_t gensvc_get_io_buf(void) {
    return (uint32_t)g_io_buf;
}

EXPORT uint32_t gensvc_get_io_buf_size(void) {
    return GENSVC_IO_BUF_SIZE;
}

EXPORT uint32_t gensvc_get_last_error(void) {
    return g_last_error;
}

EXPORT uint32_t gensvc_init(void) {
    uint32_t i;
    zero_bytes((uint8_t *)g_resources, (uint32_t)sizeof(g_resources));
    zero_bytes((uint8_t *)g_services, (uint32_t)sizeof(g_services));
    zero_bytes(g_io_buf, GENSVC_IO_BUF_SIZE);
    zero_bytes(g_parsed_args, GENSVC_MAX_ARGS_LEN);
    for (i = 0u; i < GENSVC_MAX_RESOURCES; i++) {
        g_resources[i].service_index = 0xFFFFFFFFu;
    }
    g_sc_open = 0u;
    g_last_error = ERROR_SUCCESS;
    g_initialized = 1u;

    /* Seed default ClusSvc and its core dependencies matching NT 5.1 */
    cstr_copy_bounded(g_services[0].name, "ClusSvc", GENSVC_MAX_NAME_LEN);
    g_services[0].in_use = 1u;
    g_services[0].start_type = SERVICE_AUTO_START;
    g_services[0].current_state = SERVICE_RUNNING;
    g_services[0].service_flags = SERVICE_RUNS_IN_SYSTEM_PROCESS;
    g_services[0].process_id = 400u;
    g_services[0].dep_count = 2u;
    cstr_copy_bounded(g_services[0].depend_on[0], "RpcSs", GENSVC_MAX_NAME_LEN);
    cstr_copy_bounded(g_services[0].depend_on[1], "EventLog", GENSVC_MAX_NAME_LEN);

    cstr_copy_bounded(g_services[1].name, "RpcSs", GENSVC_MAX_NAME_LEN);
    g_services[1].in_use = 1u;
    g_services[1].start_type = SERVICE_AUTO_START;
    g_services[1].current_state = SERVICE_RUNNING;
    g_services[1].service_flags = SERVICE_RUNS_IN_SYSTEM_PROCESS;
    g_services[1].process_id = 512u;

    cstr_copy_bounded(g_services[2].name, "EventLog", GENSVC_MAX_NAME_LEN);
    g_services[2].in_use = 1u;
    g_services[2].start_type = SERVICE_AUTO_START;
    g_services[2].current_state = SERVICE_RUNNING;
    g_services[2].service_flags = SERVICE_RUNS_IN_SYSTEM_PROCESS;
    g_services[2].process_id = 600u;
    g_services[2].dep_count = 1u;
    cstr_copy_bounded(g_services[2].depend_on[0], "PlugPlay", GENSVC_MAX_NAME_LEN);

    cstr_copy_bounded(g_services[3].name, "PlugPlay", GENSVC_MAX_NAME_LEN);
    g_services[3].in_use = 1u;
    g_services[3].start_type = SERVICE_AUTO_START;
    g_services[3].current_state = SERVICE_RUNNING;
    g_services[3].service_flags = SERVICE_RUNS_IN_SYSTEM_PROCESS;
    g_services[3].process_id = 420u;

    return 1u;
}

/* Register or update a simulated SCM service using name stored in g_io_buf */
EXPORT uint32_t gensvc_scm_register_service(
    uint32_t name_len,
    uint32_t start_type,
    uint32_t current_state,
    uint32_t service_flags,
    uint32_t process_id
) {
    uint32_t i;
    uint32_t idx;
    uint8_t name[GENSVC_MAX_NAME_LEN];

    if (!g_initialized) {
        gensvc_init();
    }
    if (name_len == 0u || name_len >= GENSVC_MAX_NAME_LEN) {
        return ERROR_INVALID_PARAMETER;
    }

    zero_bytes(name, GENSVC_MAX_NAME_LEN);
    copy_bytes(name, g_io_buf, name_len);
    name[name_len] = 0u;

    idx = find_service_by_name(name);
    if (idx == 0xFFFFFFFFu) {
        for (i = 0u; i < GENSVC_MAX_SCM_SERVICES; i++) {
            if (!g_services[i].in_use) {
                idx = i;
                break;
            }
        }
    }
    if (idx == 0xFFFFFFFFu) {
        return ERROR_NOT_ENOUGH_MEMORY;
    }

    zero_bytes((uint8_t *)&g_services[idx], (uint32_t)sizeof(SCM_SERVICE));
    g_services[idx].in_use = 1u;
    str_copy_bounded(g_services[idx].name, name, GENSVC_MAX_NAME_LEN);
    g_services[idx].start_type = start_type;
    g_services[idx].current_state = current_state;
    g_services[idx].service_flags = service_flags;
    g_services[idx].process_id = process_id;
    return idx + 1u;
}

EXPORT uint32_t gensvc_scm_set_failure_action(uint32_t svc_handle, uint32_t action_idx, uint32_t action_type) {
    SCM_SERVICE *svc;
    if (svc_handle == 0u || svc_handle > GENSVC_MAX_SCM_SERVICES || action_idx >= GENSVC_MAX_FAILURE_ACTIONS) {
        return ERROR_INVALID_PARAMETER;
    }
    svc = &g_services[svc_handle - 1u];
    if (!svc->in_use) {
        return ERROR_FILE_NOT_FOUND;
    }
    svc->failure_actions[action_idx] = action_type;
    if (action_idx + 1u > svc->failure_action_count) {
        svc->failure_action_count = action_idx + 1u;
    }
    return ERROR_SUCCESS;
}

EXPORT uint32_t gensvc_scm_get_failure_action(uint32_t svc_handle, uint32_t action_idx) {
    if (svc_handle == 0u || svc_handle > GENSVC_MAX_SCM_SERVICES || action_idx >= GENSVC_MAX_FAILURE_ACTIONS) {
        return 0xFFFFFFFFu;
    }
    if (!g_services[svc_handle - 1u].in_use) {
        return 0xFFFFFFFFu;
    }
    return g_services[svc_handle - 1u].failure_actions[action_idx];
}

EXPORT uint32_t gensvc_scm_get_start_type(uint32_t svc_handle) {
    if (svc_handle == 0u || svc_handle > GENSVC_MAX_SCM_SERVICES || !g_services[svc_handle - 1u].in_use) {
        return 0xFFFFFFFFu;
    }
    return g_services[svc_handle - 1u].start_type;
}

EXPORT uint32_t gensvc_scm_get_state(uint32_t svc_handle) {
    if (svc_handle == 0u || svc_handle > GENSVC_MAX_SCM_SERVICES || !g_services[svc_handle - 1u].in_use) {
        return 0xFFFFFFFFu;
    }
    return g_services[svc_handle - 1u].current_state;
}

EXPORT uint32_t gensvc_scm_set_state(uint32_t svc_handle, uint32_t state, uint32_t win32_err, uint32_t specific_err) {
    SCM_SERVICE *svc;
    if (svc_handle == 0u || svc_handle > GENSVC_MAX_SCM_SERVICES || !g_services[svc_handle - 1u].in_use) {
        return ERROR_FILE_NOT_FOUND;
    }
    svc = &g_services[svc_handle - 1u];
    svc->current_state = state;
    svc->win32_exit_code = win32_err;
    svc->service_specific_exit_code = specific_err;
    return ERROR_SUCCESS;
}

EXPORT uint32_t gensvc_scm_set_pending_polls(uint32_t svc_handle, uint32_t start_polls, uint32_t stop_polls, uint32_t shutdown_flag) {
    SCM_SERVICE *svc;
    if (svc_handle == 0u || svc_handle > GENSVC_MAX_SCM_SERVICES || !g_services[svc_handle - 1u].in_use) {
        return ERROR_FILE_NOT_FOUND;
    }
    svc = &g_services[svc_handle - 1u];
    svc->start_pending_polls_left = start_polls;
    svc->stop_pending_polls_left = stop_polls;
    svc->shutdown_in_progress = shutdown_flag ? 1u : 0u;
    return ERROR_SUCCESS;
}

/* GenSvcOpen (gensvc.c lines 660-895) */
EXPORT uint32_t gensvc_open(uint32_t svc_name_len, uint32_t use_net_name, uint32_t has_netname_dep) {
    uint32_t i;
    uint32_t idx = 0xFFFFFFFFu;
    uint8_t name[GENSVC_MAX_NAME_LEN];

    if (!g_initialized) {
        gensvc_init();
    }

    if (!g_sc_open) {
        g_sc_open = 1u;
    }

    for (i = 0u; i < GENSVC_MAX_RESOURCES; i++) {
        if (!g_resources[i].in_use) {
            idx = i;
            break;
        }
    }
    if (idx == 0xFFFFFFFFu) {
        g_last_error = ERROR_NOT_ENOUGH_MEMORY;
        return 0u;
    }

    zero_bytes((uint8_t *)&g_resources[idx], (uint32_t)sizeof(GENSVC_RESOURCE));
    g_resources[idx].in_use = 1u;
    g_resources[idx].service_index = 0xFFFFFFFFu;
    g_resources[idx].resource_state = CLUSTER_RESOURCE_OFFLINE;
    g_resources[idx].has_netname_dep = has_netname_dep ? 1u : 0u;

    if (svc_name_len > 0u) {
        if (svc_name_len >= GENSVC_MAX_NAME_LEN) {
            g_resources[idx].in_use = 0u;
            g_last_error = ERROR_INVALID_PARAMETER;
            return 0u;
        }
        zero_bytes(name, GENSVC_MAX_NAME_LEN);
        copy_bytes(name, g_io_buf, svc_name_len);
        name[svc_name_len] = 0u;

        /* Duplicate "GenSvc$<ServiceName>" semaphore check (gensvc.c line 798) */
        if (has_duplicate_sem(idx, name)) {
            g_resources[idx].in_use = 0u;
            g_last_error = ERROR_OBJECT_ALREADY_EXISTS;
            return 0u;
        }

        str_copy_bounded(g_resources[idx].params.service_name, name, GENSVC_MAX_NAME_LEN);
        g_resources[idx].has_sem = 1u;
        g_resources[idx].params.use_network_name =
            (use_net_name <= PARAM_MAX__USENETWORKNAME) ? use_net_name : PARAM_DEFAULT__USENETWORKNAME;
    }

    g_last_error = ERROR_SUCCESS;
    return idx + 1u;
}

/* GenSvcSetStartupParameters helper to load StartupParameters from g_io_buf */
EXPORT uint32_t gensvc_set_startup_params(uint32_t resid, uint32_t params_len) {
    GENSVC_RESOURCE *res;
    if (resid == 0u || resid > GENSVC_MAX_RESOURCES || params_len >= GENSVC_MAX_ARGS_LEN) {
        return ERROR_INVALID_PARAMETER;
    }
    res = &g_resources[resid - 1u];
    if (!res->in_use) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    zero_bytes(res->params.startup_parameters, GENSVC_MAX_ARGS_LEN);
    if (params_len > 0u) {
        copy_bytes(res->params.startup_parameters, g_io_buf, params_len);
        res->params.startup_parameters[params_len] = 0u;
    }
    return ERROR_SUCCESS;
}

/* Exported wparse_cmdline wrapper: reads cmdline from g_io_buf, writes NUL-separated args to g_parsed_args */
EXPORT uint32_t gensvc_parse_cmdline(uint32_t cmd_len) {
    uint32_t numargs = 0u;
    uint32_t numchars = 0u;
    if (cmd_len >= GENSVC_IO_BUF_SIZE) {
        return 0u;
    }
    zero_bytes(g_parsed_args, GENSVC_MAX_ARGS_LEN);
    parse_cmdline_internal(
        g_io_buf, cmd_len,
        g_parsed_args, GENSVC_MAX_ARGS_LEN,
        g_parsed_offsets, GENSVC_MAX_PARSED_ARGS,
        &numargs, &numchars
    );
    /* Return packed (numargs << 16) | (numchars & 0xFFFF) */
    return ((numargs & 0xFFFFu) << 16u) | (numchars & 0xFFFFu);
}

EXPORT uint32_t gensvc_get_parsed_args_ptr(void) {
    return (uint32_t)g_parsed_args;
}

/* GenSvcValidateService helper: reads ServiceName from g_io_buf */
EXPORT uint32_t gensvc_validate_service_name(uint32_t name_len) {
    uint8_t name[GENSVC_MAX_NAME_LEN];
    if (!g_initialized) {
        gensvc_init();
    }
    if (name_len == 0u || name_len >= GENSVC_MAX_NAME_LEN) {
        return ERROR_INVALID_PARAMETER;
    }
    zero_bytes(name, GENSVC_MAX_NAME_LEN);
    copy_bytes(name, g_io_buf, name_len);
    name[name_len] = 0u;
    return is_valid_service(name);
}

/*
 * GenSvcOnline + GenSvcOnlineThread (gensvc.c lines 186-652, 899-939).
 * Executes synchronously in freestanding WASM without spawning threads.
 */
EXPORT uint32_t gensvc_online(uint32_t resid) {
    GENSVC_RESOURCE *res;
    SCM_SERVICE *svc;
    uint32_t svc_idx;
    uint32_t i;
    uint32_t retry_count = GENSVC_ONLINE_RETRY_COUNT;
    uint32_t status = ERROR_SUCCESS;

    if (resid == 0u || resid > GENSVC_MAX_RESOURCES) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res = &g_resources[resid - 1u];
    if (!res->in_use) {
        return ERROR_RESOURCE_NOT_FOUND;
    }

    res->resource_state = CLUSTER_RESOURCE_FAILED;
    res->check_point = 1u;
    res->dw_service_pid = 0u;

    /* Required property check: ServiceName */
    if (res->params.service_name[0] == 0u) {
        status = ERROR_INVALID_DATA;
        goto error_exit;
    }

    /* Parse startup parameters via wparse_cmdline */
    if (res->params.startup_parameters[0] != 0u) {
        zero_bytes(g_parsed_args, GENSVC_MAX_ARGS_LEN);
        parse_cmdline_internal(
            res->params.startup_parameters,
            str_len_max(res->params.startup_parameters, GENSVC_MAX_ARGS_LEN),
            g_parsed_args, GENSVC_MAX_ARGS_LEN,
            g_parsed_offsets, GENSVC_MAX_PARSED_ARGS,
            &res->last_arg_count,
            &res->last_arg_chars
        );
    } else {
        res->last_arg_count = 0u;
        res->last_arg_chars = 0u;
    }

    /* OpenService */
    svc_idx = find_service_by_name(res->params.service_name);
    if (svc_idx == 0xFFFFFFFFu) {
        status = ERROR_FILE_NOT_FOUND;
        goto error_exit;
    }
    res->service_index = svc_idx;
    svc = &g_services[svc_idx];

    /* Check QueryServiceConfig: reject SERVICE_DISABLED (gensvc.c line 346) */
    if (svc->start_type == SERVICE_DISABLED) {
        status = ERROR_SERVICE_DISABLED;
        goto error_exit;
    }

    /* ChangeServiceConfig: force SERVICE_DEMAND_START (gensvc.c line 360) */
    svc->start_type = SERVICE_DEMAND_START;

    /* QueryServiceConfig2 / ChangeServiceConfig2: SC_ACTION_RESTART -> SC_ACTION_NONE (gensvc.c lines 413-419) */
    for (i = 0u; i < svc->failure_action_count; i++) {
        if (svc->failure_actions[i] == SC_ACTION_RESTART) {
            svc->failure_actions[i] = SC_ACTION_NONE;
        }
    }

    /* Environment block uses network name when UseNetworkName != 0 (gensvc.c line 424) */
    svc->last_env_uses_netname = res->params.use_network_name ? 1u : 0u;
    svc->last_start_arg_count = res->last_arg_count;

    /* StartServiceW (gensvc.c line 523) */
    if (svc->current_state == SERVICE_RUNNING) {
        status = ERROR_SUCCESS;
    } else if (svc->start_pending_polls_left > 0u) {
        svc->current_state = SERVICE_START_PENDING;
    } else if (svc->win32_exit_code != ERROR_SUCCESS) {
        /* Simulated failure during startup */
        svc->current_state = SERVICE_STOPPED;
    } else {
        svc->current_state = SERVICE_RUNNING;
    }

    /* Polling loop while SERVICE_START_PENDING (gensvc.c lines 550-585) */
    while (retry_count > 0u) {
        retry_count--;
        res->resource_state = CLUSTER_RESOURCE_ONLINE_PENDING;
        res->check_point++;
        res->resource_state = CLUSTER_RESOURCE_FAILED;

        if (svc->current_state != SERVICE_START_PENDING) {
            break;
        }

        if (svc->start_pending_polls_left > 0u) {
            svc->start_pending_polls_left--;
            if (svc->start_pending_polls_left == 0u) {
                svc->current_state = (svc->win32_exit_code == ERROR_SUCCESS)
                    ? SERVICE_RUNNING
                    : SERVICE_STOPPED;
            }
        } else {
            break;
        }
    }

    if (retry_count == 0u && svc->current_state == SERVICE_START_PENDING) {
        status = ERROR_IO_PENDING;
        goto error_exit;
    }

    if (svc->current_state != SERVICE_RUNNING) {
        if (svc->win32_exit_code == 1066u /* ERROR_SERVICE_SPECIFIC_ERROR */) {
            status = svc->service_specific_exit_code;
        } else {
            status = svc->win32_exit_code ? svc->win32_exit_code : ERROR_SERVICE_NOT_ACTIVE;
        }
        goto error_exit;
    }

    res->resource_state = CLUSTER_RESOURCE_ONLINE;
    /* gensvc.c line 623: store PID only if NOT running in system process */
    if ((svc->service_flags & SERVICE_RUNS_IN_SYSTEM_PROCESS) == 0u) {
        res->dw_service_pid = svc->process_id;
    }

error_exit:
    res->online = (res->resource_state == CLUSTER_RESOURCE_ONLINE) ? 1u : 0u;
    res->last_status = status;
    g_last_error = status;
    return status;
}

/* GenSvcOffline + GenSvcOfflineThread (gensvc.c lines 1126-1312) */
EXPORT uint32_t gensvc_offline(uint32_t resid) {
    GENSVC_RESOURCE *res;
    SCM_SERVICE *svc;
    uint32_t retry_count = GENSVC_OFFLINE_RETRY_COUNT;
    uint32_t did_stop = 0u;
    uint32_t status = ERROR_SUCCESS;

    if (resid == 0u || resid > GENSVC_MAX_RESOURCES) {
        return ERROR_RESOURCE_NOT_FOUND;
    }
    res = &g_resources[resid - 1u];
    if (!res->in_use) {
        return ERROR_RESOURCE_NOT_FOUND;
    }

    res->resource_state = CLUSTER_RESOURCE_FAILED;
    res->check_point = 1u;

    if (res->service_index == 0xFFFFFFFFu || res->service_index >= GENSVC_MAX_SCM_SERVICES) {
        res->resource_state = CLUSTER_RESOURCE_OFFLINE;
        res->online = 0u;
        res->last_status = ERROR_SUCCESS;
        return ERROR_SUCCESS;
    }

    svc = &g_services[res->service_index];

    while (retry_count > 0u) {
        retry_count--;
        res->resource_state = CLUSTER_RESOURCE_OFFLINE_PENDING;
        res->check_point++;
        res->resource_state = CLUSTER_RESOURCE_FAILED;

        if (svc->shutdown_in_progress) {
            /* gensvc.c line 1277: brute-force terminate during shutdown */
            svc->current_state = SERVICE_STOPPED;
            svc->process_id = 0u;
            res->service_index = 0xFFFFFFFFu;
            res->dw_service_pid = 0u;
            res->online = 0u;
            res->resource_state = CLUSTER_RESOURCE_OFFLINE;
            status = ERROR_SUCCESS;
            break;
        }

        if (!did_stop) {
            did_stop = 1u;
            if (svc->stop_pending_polls_left > 0u) {
                svc->current_state = SERVICE_STOP_PENDING;
            } else {
                svc->current_state = SERVICE_STOPPED;
            }
        } else {
            if (svc->stop_pending_polls_left > 0u) {
                svc->stop_pending_polls_left--;
                if (svc->stop_pending_polls_left == 0u) {
                    svc->current_state = SERVICE_STOPPED;
                }
            } else {
                svc->current_state = SERVICE_STOPPED;
            }
        }

        if (svc->current_state == SERVICE_STOPPED) {
            res->online = 0u;
            res->resource_state = CLUSTER_RESOURCE_OFFLINE;
            res->service_index = 0xFFFFFFFFu;
            res->dw_service_pid = 0u;
            status = ERROR_SUCCESS;
            break;
        }
    }

    res->last_status = status;
    g_last_error = status;
    return status;
}

EXPORT void gensvc_terminate(uint32_t resid) {
    if (resid == 0u || resid > GENSVC_MAX_RESOURCES) {
        return;
    }
    if (!g_resources[resid - 1u].in_use) {
        return;
    }
    terminate_internal(&g_resources[resid - 1u]);
}

EXPORT uint32_t gensvc_is_alive(uint32_t resid) {
    return verify_service(resid, 1u);
}

EXPORT uint32_t gensvc_looks_alive(uint32_t resid) {
    return verify_service(resid, 0u);
}

EXPORT void gensvc_close(uint32_t resid) {
    GENSVC_RESOURCE *res;
    if (resid == 0u || resid > GENSVC_MAX_RESOURCES) {
        return;
    }
    res = &g_resources[resid - 1u];
    if (!res->in_use) {
        return;
    }
    terminate_internal(res);
    zero_bytes((uint8_t *)res, (uint32_t)sizeof(GENSVC_RESOURCE));
    res->service_index = 0xFFFFFFFFu;
}

/* State accessors for diagnostics and tests */
EXPORT uint32_t gensvc_get_state(uint32_t resid) {
    if (resid == 0u || resid > GENSVC_MAX_RESOURCES || !g_resources[resid - 1u].in_use) {
        return 0xFFFFFFFFu;
    }
    return g_resources[resid - 1u].resource_state;
}

EXPORT uint32_t gensvc_get_pid(uint32_t resid) {
    if (resid == 0u || resid > GENSVC_MAX_RESOURCES || !g_resources[resid - 1u].in_use) {
        return 0u;
    }
    return g_resources[resid - 1u].dw_service_pid;
}

EXPORT uint32_t gensvc_get_checkpoint(uint32_t resid) {
    if (resid == 0u || resid > GENSVC_MAX_RESOURCES || !g_resources[resid - 1u].in_use) {
        return 0u;
    }
    return g_resources[resid - 1u].check_point;
}

/*
 * GenSvcResourceControl (gensvc.c lines 1730-1820)
 * Returns ERROR_SUCCESS / ERROR_MORE_DATA / ERROR_INVALID_FUNCTION / Win32 error.
 * Uses g_io_buf as InBuffer/OutBuffer. BytesReturned is written at the end via out param.
 * For CLUSCTL_RESOURCE_VALIDATE/SET_PRIVATE_PROPERTIES, caller passes:
 *   g_io_buf[0..3] = use_network_name (uint32 LE)
 *   g_io_buf[4..4+in_len-5] = ServiceName ASCII string (optional; if len > 4)
 */
EXPORT uint32_t gensvc_resource_control(
    uint32_t resid,
    uint32_t control_code,
    uint32_t in_size,
    uint32_t out_size,
    uint32_t bytes_returned_out_ptr
) {
    GENSVC_RESOURCE *res;
    uint32_t *bytes_ret = (uint32_t *)bytes_returned_out_ptr;
    uint32_t status = ERROR_INVALID_FUNCTION;
    uint32_t pos = 0u;
    uint32_t i;

    if (resid == 0u || resid > GENSVC_MAX_RESOURCES) {
        return 0u; /* matches gensvc.c line 1744: returns FALSE for NULL resourceEntry */
    }
    res = &g_resources[resid - 1u];
    if (!res->in_use) {
        return 0u;
    }
    res->last_control_count++;

    if (bytes_ret != 0) {
        *bytes_ret = 0u;
    }

    switch (control_code) {
        case CLUSCTL_RESOURCE_UNKNOWN:
            status = ERROR_SUCCESS;
            break;

        case CLUSCTL_RESOURCE_ENUM_PRIVATE_PROPERTIES:
            for (i = 0u; i < 3u; i++) {
                pos = append_cstr(g_io_buf, out_size, pos, g_gensvc_props[i].name);
            }
            if (pos < out_size) {
                g_io_buf[pos] = 0u;
            }
            pos++;
            if (bytes_ret != 0) {
                *bytes_ret = pos;
            }
            status = (pos <= out_size) ? ERROR_SUCCESS : ERROR_MORE_DATA;
            break;

        case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTY_FMTS:
            for (i = 0u; i < 3u; i++) {
                pos = append_cstr(g_io_buf, out_size, pos, g_gensvc_props[i].name);
                if (pos + 4u <= out_size) {
                    write_u32_le(&g_io_buf[pos], g_gensvc_props[i].format);
                }
                pos += 4u;
            }
            if (bytes_ret != 0) {
                *bytes_ret = pos;
            }
            status = (pos <= out_size) ? ERROR_SUCCESS : ERROR_MORE_DATA;
            break;

        case CLUSCTL_RESOURCE_GET_PRIVATE_PROPERTIES:
            pos = append_cstr(g_io_buf, out_size, pos, "ServiceName");
            pos = append_cstr(g_io_buf, out_size, pos, (const char *)res->params.service_name);
            pos = append_cstr(g_io_buf, out_size, pos, "StartupParameters");
            pos = append_cstr(g_io_buf, out_size, pos, (const char *)res->params.startup_parameters);
            pos = append_cstr(g_io_buf, out_size, pos, "UseNetworkName");
            if (pos + 4u <= out_size) {
                write_u32_le(&g_io_buf[pos], res->params.use_network_name);
            }
            pos += 4u;
            if (bytes_ret != 0) {
                *bytes_ret = pos;
            }
            status = (pos <= out_size) ? ERROR_SUCCESS : ERROR_MORE_DATA;
            break;

        case CLUSCTL_RESOURCE_VALIDATE_PRIVATE_PROPERTIES:
        case CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES: {
            uint32_t new_use_net;
            uint8_t new_svc[GENSVC_MAX_NAME_LEN];

            if (in_size < 4u) {
                status = ERROR_INVALID_DATA;
                break;
            }
            new_use_net = (uint32_t)g_io_buf[0]
                        | ((uint32_t)g_io_buf[1] << 8u)
                        | ((uint32_t)g_io_buf[2] << 16u)
                        | ((uint32_t)g_io_buf[3] << 24u);

            if (new_use_net > PARAM_MAX__USENETWORKNAME) {
                status = ERROR_INVALID_PARAMETER;
                break;
            }

            zero_bytes(new_svc, GENSVC_MAX_NAME_LEN);
            if (in_size > 4u) {
                uint32_t slen = in_size - 4u;
                if (slen >= GENSVC_MAX_NAME_LEN) {
                    status = ERROR_INVALID_PARAMETER;
                    break;
                }
                copy_bytes(new_svc, &g_io_buf[4], slen);
                new_svc[slen] = 0u;
            } else {
                str_copy_bounded(new_svc, res->params.service_name, GENSVC_MAX_NAME_LEN);
            }

            status = is_valid_service(new_svc);
            if (status != ERROR_SUCCESS) {
                break;
            }

            /* gensvc.c line 2099: UseNetworkName requires Network Name dependency */
            if (new_use_net && !res->has_netname_dep) {
                status = ERROR_DEPENDENCY_NOT_FOUND;
                break;
            }

            if (!res->has_sem && has_duplicate_sem(resid - 1u, new_svc)) {
                status = ERROR_OBJECT_ALREADY_EXISTS;
                break;
            }

            if (control_code == CLUSCTL_RESOURCE_SET_PRIVATE_PROPERTIES) {
                str_copy_bounded(res->params.service_name, new_svc, GENSVC_MAX_NAME_LEN);
                res->params.use_network_name = new_use_net;
                res->has_sem = 1u;
                /* gensvc.c line 2258: return ERROR_RESOURCE_PROPERTIES_STORED if online */
                if (res->online) {
                    status = ERROR_RESOURCE_PROPERTIES_STORED;
                } else {
                    status = ERROR_SUCCESS;
                }
            } else {
                status = ERROR_SUCCESS;
            }
            break;
        }

        default:
            status = ERROR_INVALID_FUNCTION;
            break;
    }

    res->last_status = status;
    g_last_error = status;
    return status;
}

/* GenSvcResourceTypeControl (gensvc.c lines 1824-1899) */
EXPORT uint32_t gensvc_resource_type_control(
    uint32_t control_code,
    uint32_t out_size,
    uint32_t bytes_returned_out_ptr
) {
    uint32_t *bytes_ret = (uint32_t *)bytes_returned_out_ptr;
    uint32_t pos = 0u;
    uint32_t i;

    if (bytes_ret != 0) {
        *bytes_ret = 0u;
    }

    switch (control_code) {
        case CLUSCTL_RESOURCE_TYPE_UNKNOWN:
            return ERROR_SUCCESS;

        case CLUSCTL_RESOURCE_TYPE_ENUM_PRIVATE_PROPERTIES:
            for (i = 0u; i < 3u; i++) {
                pos = append_cstr(g_io_buf, out_size, pos, g_gensvc_props[i].name);
            }
            if (pos < out_size) {
                g_io_buf[pos] = 0u;
            }
            pos++;
            if (bytes_ret != 0) {
                *bytes_ret = pos;
            }
            return (pos <= out_size) ? ERROR_SUCCESS : ERROR_MORE_DATA;

        case CLUSCTL_RESOURCE_TYPE_GET_PRIVATE_RESOURCE_PROPERTY_FMTS:
            for (i = 0u; i < 3u; i++) {
                pos = append_cstr(g_io_buf, out_size, pos, g_gensvc_props[i].name);
                if (pos + 4u <= out_size) {
                    write_u32_le(&g_io_buf[pos], g_gensvc_props[i].format);
                }
                pos += 4u;
            }
            if (bytes_ret != 0) {
                *bytes_ret = pos;
            }
            return (pos <= out_size) ? ERROR_SUCCESS : ERROR_MORE_DATA;

        default:
            return ERROR_INVALID_FUNCTION;
    }
}
