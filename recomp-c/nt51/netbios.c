/*
 * netbios.c - NT 5.1 XPSP1 NetBIOS kernel driver subsystem (netbios.sys)
 * Standalone freestanding C->WASM port.
 *
 * Source references (/home/dev/src/NT5.1/Source/XPSP1/NT/):
 *   net/netbios/sys/nb.h       - NCB_COMPLETE macro semantics
 *   net/netbios/sys/nbconst.h  - MAXIMUM_LANA/CONNECTION/ADDRESS, signatures, PLANA states
 *   net/netbios/sys/nbtypes.h  - AB, CB, LANA_INFO, RESET_PARAMETERS layouts
 *   net/netbios/sys/error.c    - Nb_Error_Map, NbMakeNbError, LanAlertQueue helpers
 *   net/netbios/sys/address.c  - NbAddName, NbDeleteName, NewAb, FindAb, FindAbUsingNum, CleanupAb
 *   net/netbios/sys/connect.c  - NewCb, NbCall, NbListen, NbCallCompletion, NbHangup, CleanupCb
 *   public/sdk/inc/nb30.h      - NCB commands, NRC_* return codes, NAME_FLAGS, session states
 *   public/internal/net/inc/nb30p.h - private NCB extensions and STATUS_HANGUP_REQUIRED
 *
 * ABI rules:
 *   All exported function parameters use uint32_t (no signext i8).
 *   Large state tables are static globals (64 KiB wasm32 stack).
 *   No libc imports (no memcpy/memset/__multi3).
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* ------------------------------------------------------------------ */
/* NT 5.1 nbconst.h constants                                         */
/* ------------------------------------------------------------------ */

#define NB_MAXIMUM_LANA             254u
#define NB_MAXIMUM_CONNECTION       254u
#define NB_MAXIMUM_ADDRESS          255u
#define NB_DEFAULT_IO_STACKSIZE     4u

/* Private ncb_command values used in file.c and address.c (nbconst.h) */
#define NCBADDRESERVED              0x7Fu
#define NCBADDBROADCAST             0x7Eu

/* Structure signatures (nbconst.h) */
#define NB_SIGNATURE_BASE           0xB1050000u
#define AB_SIGNATURE                (NB_SIGNATURE_BASE + 0x000000ABu)
#define CB_SIGNATURE                (NB_SIGNATURE_BASE + 0x000000CBu)
#define FCB_SIGNATURE               (NB_SIGNATURE_BASE + 0x00000001u)
#define LANA_INFO_SIGNATURE         (NB_SIGNATURE_BASE + 0x00000002u)

/* PLANA status values (nbconst.h) */
#define NB_INITIALIZING             0x00000001u
#define NB_INITIALIZED              0x00000002u
#define NB_DELETING                 0x00000003u
#define NB_ABANDONED                0x00000004u

/* ------------------------------------------------------------------ */
/* NT 5.1 nb30.h and nb30p.h constants                                */
/* ------------------------------------------------------------------ */

#define NCBNAMSZ                    16u
#define ASYNCH                      0x80u

/* NCB command codes (nb30.h) */
#define NCBCALL                     0x10u
#define NCBLISTEN                   0x11u
#define NCBHANGUP                   0x12u
#define NCBSEND                     0x14u
#define NCBRECV                     0x15u
#define NCBRECVANY                  0x16u
#define NCBCHAINSEND                0x17u
#define NCBDGSEND                   0x20u
#define NCBDGRECV                   0x21u
#define NCBDGSENDBC                 0x22u
#define NCBDGRECVBC                 0x23u
#define NCBADDNAME                  0x30u
#define NCBDELNAME                  0x31u
#define NCBRESET                    0x32u
#define NCBASTAT                    0x33u
#define NCBSSTAT                    0x34u
#define NCBCANCEL                   0x35u
#define NCBADDGRNAME                0x36u
#define NCBENUM                     0x37u
#define NCBUNLINK                   0x70u
#define NCBSENDNA                   0x71u
#define NCBCHAINSENDNA              0x72u
#define NCBLANSTALERT               0x73u
#define NCBACTION                   0x77u
#define NCBFINDNAME                 0x78u
#define NCBTRACE                    0x79u

/* Private extensions (nb30p.h) */
#define NCALLNIU                    0x74u
#define NCBQUICKADDNAME             0x75u
#define NCBQUICKADDGRNAME           0x76u

/* NAME_BUFFER name_flags bits (nb30.h) */
#define NAME_FLAGS_MASK             0x87u
#define GROUP_NAME                  0x80u
#define UNIQUE_NAME                 0x00u
#define REGISTERING                 0x00u
#define REGISTERED                  0x04u
#define DEREGISTERED                0x05u
#define DUPLICATE                   0x06u
#define DUPLICATE_DEREG             0x07u

/* SESSION_BUFFER state values (nb30.h) */
#define LISTEN_OUTSTANDING          0x01u
#define CALL_PENDING                0x02u
#define SESSION_ESTABLISHED         0x03u
#define HANGUP_PENDING              0x04u
#define HANGUP_COMPLETE             0x05u
#define SESSION_ABORTED             0x06u

/* NCB return codes (nb30.h) */
#define NRC_GOODRET                 0x00u
#define NRC_BUFLEN                  0x01u
#define NRC_ILLCMD                  0x03u
#define NRC_CMDTMO                  0x05u
#define NRC_INCOMP                  0x06u
#define NRC_BADDR                   0x07u
#define NRC_SNUMOUT                 0x08u
#define NRC_NORES                   0x09u
#define NRC_SCLOSED                 0x0Au
#define NRC_CMDCAN                  0x0Bu
#define NRC_DUPNAME                 0x0Du
#define NRC_NAMTFUL                 0x0Eu
#define NRC_ACTSES                  0x0Fu
#define NRC_LOCTFUL                 0x11u
#define NRC_REMTFUL                 0x12u
#define NRC_ILLNN                   0x13u
#define NRC_NOCALL                  0x14u
#define NRC_NOWILD                  0x15u
#define NRC_INUSE                   0x16u
#define NRC_NAMERR                  0x17u
#define NRC_SABORT                  0x18u
#define NRC_NAMCONF                 0x19u
#define NRC_IFBUSY                  0x21u
#define NRC_TOOMANY                 0x22u
#define NRC_BRIDGE                  0x23u
#define NRC_CANOCCR                 0x24u
#define NRC_CANCEL                  0x26u
#define NRC_DUPENV                  0x30u
#define NRC_ENVNOTDEF               0x34u
#define NRC_OSRESNOTAV              0x35u
#define NRC_MAXAPPS                 0x36u
#define NRC_NOSAPS                  0x37u
#define NRC_NORESOURCES             0x38u
#define NRC_INVADDRESS              0x39u
#define NRC_INVDDID                 0x3Bu
#define NRC_LOCKFAIL                0x3Cu
#define NRC_OPENERR                 0x3Fu
#define NRC_SYSTEM                  0x40u
#define NRC_PENDING                 0xFFu

/* Command category bitmask for nb_classify_command() */
#define NB_CAT_UNKNOWN              0x00u
#define NB_CAT_SESSION              0x01u
#define NB_CAT_DATA                 0x02u
#define NB_CAT_DATAGRAM             0x03u
#define NB_CAT_NAME                 0x04u
#define NB_CAT_ADMIN                0x05u
#define NB_CAT_PRIVATE              0x06u

/* NTSTATUS constants referenced by net/netbios/sys/error.c */
#define NT_STATUS_SUCCESS                   0x00000000u
#define NT_STATUS_PENDING                   0x00000103u
#define NT_STATUS_BUFFER_OVERFLOW           0x80000005u
#define NT_STATUS_UNSUCCESSFUL              0xC0000001u
#define NT_STATUS_INVALID_HANDLE            0xC0000008u
#define NT_STATUS_INVALID_PARAMETER         0xC000000Du
#define NT_STATUS_INVALID_DEVICE_REQUEST    0xC0000010u
#define NT_STATUS_BUFFER_TOO_SMALL          0xC0000023u
#define NT_STATUS_SHARING_VIOLATION         0xC0000043u
#define NT_STATUS_INSUFFICIENT_RESOURCES    0xC000009Au
#define NT_STATUS_WORKING_SET_QUOTA         0xC00000A1u
#define NT_STATUS_IO_TIMEOUT                0xC00000B5u
#define NT_STATUS_BAD_NETWORK_PATH          0xC00000BEu
#define NT_STATUS_CANCELLED                 0xC0000120u
#define NT_STATUS_LINK_FAILED               0xC000013Eu
#define NT_STATUS_REMOTE_NOT_LISTENING      0xC00000BCu
#define NT_STATUS_DUPLICATE_NAME            0xC00000BDu
#define NT_STATUS_TOO_MANY_NAMES            0xC00000CDu
#define NT_STATUS_TOO_MANY_SESSIONS         0xC00000CEu
#define NT_STATUS_REMOTE_DISCONNECT         0xC000013Cu
#define NT_STATUS_LOCAL_DISCONNECT          0xC000013Bu
#define NT_STATUS_CONNECTION_RESET          0xC000020Du
#define NT_STATUS_CONNECTION_REFUSED        0xC0000236u
#define NT_STATUS_HOST_UNREACHABLE          0xC000023Du
#define NT_STATUS_ACCESS_VIOLATION          0xC0000005u
#define NT_STATUS_NONEXISTENT_EA_ENTRY      0xC0000052u
#define NT_STATUS_HANGUP_REQUIRED           0x80010001u

/* Hangup delay tick count from connect.c CleanupCb (40 * 500ms = 20s) */
#define NB_HANGUP_DELAY_TICKS       40u

/* ------------------------------------------------------------------ */
/* Error mapping table from net/netbios/sys/error.c (Nb_Error_Map)    */
/* ------------------------------------------------------------------ */

struct nb_error_entry {
    uint8_t  nb_error;
    uint32_t nt_status;
};

static const struct nb_error_entry g_nb_error_map[] = {
    { NRC_GOODRET,   NT_STATUS_SUCCESS },
    { NRC_PENDING,   NT_STATUS_PENDING },
    { NRC_ILLCMD,    NT_STATUS_INVALID_DEVICE_REQUEST },
    { NRC_BUFLEN,    NT_STATUS_INVALID_PARAMETER },
    { NRC_CMDTMO,    NT_STATUS_IO_TIMEOUT },
    { NRC_INCOMP,    NT_STATUS_BUFFER_OVERFLOW },
    { NRC_INCOMP,    NT_STATUS_BUFFER_TOO_SMALL },
    { NRC_SNUMOUT,   NT_STATUS_INVALID_HANDLE },
    { NRC_NORES,     NT_STATUS_INSUFFICIENT_RESOURCES },
    { NRC_CMDCAN,    NT_STATUS_CANCELLED },
    { NRC_INUSE,     NT_STATUS_DUPLICATE_NAME },
    { NRC_NAMTFUL,   NT_STATUS_TOO_MANY_NAMES },
    { NRC_LOCTFUL,   NT_STATUS_TOO_MANY_SESSIONS },
    { NRC_REMTFUL,   NT_STATUS_REMOTE_NOT_LISTENING },
    { NRC_NOCALL,    NT_STATUS_BAD_NETWORK_PATH },
    { NRC_NOCALL,    NT_STATUS_HOST_UNREACHABLE },
    { NRC_NOCALL,    NT_STATUS_CONNECTION_REFUSED },
    { NRC_LOCKFAIL,  NT_STATUS_WORKING_SET_QUOTA },
    { NRC_SABORT,    NT_STATUS_REMOTE_DISCONNECT },
    { NRC_SABORT,    NT_STATUS_CONNECTION_RESET },
    { NRC_SCLOSED,   NT_STATUS_LOCAL_DISCONNECT },
    { NRC_SABORT,    NT_STATUS_LINK_FAILED },
    { NRC_DUPNAME,   NT_STATUS_SHARING_VIOLATION },
    { NRC_SYSTEM,    NT_STATUS_UNSUCCESSFUL },
    { NRC_BUFLEN,    NT_STATUS_ACCESS_VIOLATION },
    { NRC_ILLCMD,    NT_STATUS_NONEXISTENT_EA_ENTRY }
};

#define NUM_NB_ERRORS (sizeof(g_nb_error_map) / sizeof(g_nb_error_map[0]))

/* ------------------------------------------------------------------ */
/* Static state tables (AB, CB, LANA_INFO mirrors of nbtypes.h)       */
/* ------------------------------------------------------------------ */

#define NB_MAX_LANA_SLOTS           8u

struct nb_ab {
    uint32_t signature;
    uint32_t current_users;
    uint8_t  used;
    uint8_t  name_number;
    uint8_t  status;
    uint8_t  name_length;
    uint8_t  name[NCBNAMSZ];
};

struct nb_cb {
    uint32_t signature;
    uint8_t  used;
    uint8_t  session_number;
    uint8_t  local_name_num;
    uint8_t  status;
    uint8_t  disconnect_reported;
    uint8_t  recv_timeout;
    uint8_t  send_timeout;
    uint8_t  hangup_ticks;
    uint8_t  pending_sends;
    uint8_t  pending_recvs;
    uint8_t  pad[2];
    uint8_t  remote_name[NCBNAMSZ];
};

struct nb_lana {
    uint32_t signature;
    uint32_t status;
    uint8_t  used;
    uint8_t  lana_num;
    uint8_t  max_addresses;
    uint8_t  max_connections;
    uint32_t next_address;
    uint32_t address_count;
    uint32_t next_connection;
    uint32_t connection_count;
    uint32_t lan_alert_count;
    struct nb_ab ab[NB_MAXIMUM_ADDRESS + 1u];
    struct nb_cb cb[NB_MAXIMUM_CONNECTION + 1u];
};

static struct nb_lana g_lanas[NB_MAX_LANA_SLOTS];

/* Scratch 16-byte name buffers for WASM callers without linear memory helpers */
static uint8_t g_name_a[NCBNAMSZ];
static uint8_t g_name_b[NCBNAMSZ];
static uint8_t g_lana_enum_out[NB_MAXIMUM_LANA + 2u]; /* [0]=length, [1..]=lana[] */

/* Driver-level counters */
static uint32_t g_stat_adds;
static uint32_t g_stat_dels;
static uint32_t g_stat_calls;
static uint32_t g_stat_listens;
static uint32_t g_stat_hangups;
static uint32_t g_stat_aborts;
static uint32_t g_stat_errors;
static uint32_t g_stat_alerts_completed;
static uint32_t g_stat_max_lana;

/* ------------------------------------------------------------------ */
/* Internal freestanding byte helpers                                 */
/* ------------------------------------------------------------------ */

static void nb_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void nb_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t nb_names_equal(const uint8_t *a, const uint8_t *b) {
    uint32_t i;
    for (i = 0u; i < NCBNAMSZ; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static void nb_format_name(uint8_t *dst, const uint8_t *src, uint32_t src_len, uint32_t suffix) {
    uint32_t i;
    uint32_t copy_len = src_len;
    if (copy_len > (NCBNAMSZ - 1u)) {
        copy_len = NCBNAMSZ - 1u;
    }
    for (i = 0u; i < copy_len; i++) {
        uint8_t ch = src[i];
        if (ch >= (uint8_t)'a' && ch <= (uint8_t)'z') {
            ch = (uint8_t)(ch - ((uint8_t)'a' - (uint8_t)'A'));
        }
        dst[i] = ch;
    }
    for (; i < (NCBNAMSZ - 1u); i++) {
        dst[i] = (uint8_t)' ';
    }
    dst[NCBNAMSZ - 1u] = (uint8_t)(suffix & 0xFFu);
}

static struct nb_lana *nb_find_lana(uint32_t lana_num) {
    uint32_t i;
    if (lana_num > NB_MAXIMUM_LANA) {
        return (struct nb_lana *)0;
    }
    for (i = 0u; i < NB_MAX_LANA_SLOTS; i++) {
        if (g_lanas[i].used && g_lanas[i].lana_num == (uint8_t)lana_num) {
            return &g_lanas[i];
        }
    }
    return (struct nb_lana *)0;
}

static struct nb_lana *nb_find_active_lana(uint32_t lana_num) {
    struct nb_lana *plana = nb_find_lana(lana_num);
    if (!plana || plana->status != NB_INITIALIZED) {
        return (struct nb_lana *)0;
    }
    return plana;
}

static uint32_t nb_has_active_session_on_name(const struct nb_lana *plana, uint32_t name_num) {
    uint32_t i;
    for (i = 1u; i <= NB_MAXIMUM_CONNECTION; i++) {
        const struct nb_cb *pcb = &plana->cb[i];
        if (pcb->used && pcb->local_name_num == (uint8_t)name_num) {
            if (pcb->status == SESSION_ESTABLISHED ||
                pcb->status == CALL_PENDING ||
                pcb->status == HANGUP_PENDING) {
                return 1u;
            }
        }
    }
    return 0u;
}

static void nb_deref_ab(struct nb_lana *plana, uint32_t name_num) {
    struct nb_ab *pab;
    if (name_num > NB_MAXIMUM_ADDRESS) {
        return;
    }
    pab = &plana->ab[name_num];
    if (!pab->used || pab->current_users == 0u) {
        return;
    }
    pab->current_users--;
    if (pab->current_users == 0u) {
        if (name_num != 0u && name_num != NB_MAXIMUM_ADDRESS && plana->address_count > 0u) {
            plana->address_count--;
        }
        nb_zero_bytes((uint8_t *)pab, (uint32_t)sizeof(struct nb_ab));
    }
}

/* ------------------------------------------------------------------ */
/* Public exports: reset & constants                                  */
/* ------------------------------------------------------------------ */

WASM_EXPORT void nb_reset_all(void) {
    uint32_t i;
    for (i = 0u; i < NB_MAX_LANA_SLOTS; i++) {
        nb_zero_bytes((uint8_t *)&g_lanas[i], (uint32_t)sizeof(struct nb_lana));
    }
    nb_zero_bytes(g_name_a, NCBNAMSZ);
    nb_zero_bytes(g_name_b, NCBNAMSZ);
    nb_zero_bytes(g_lana_enum_out, (uint32_t)sizeof(g_lana_enum_out));
    g_stat_adds = 0u;
    g_stat_dels = 0u;
    g_stat_calls = 0u;
    g_stat_listens = 0u;
    g_stat_hangups = 0u;
    g_stat_aborts = 0u;
    g_stat_errors = 0u;
    g_stat_alerts_completed = 0u;
    g_stat_max_lana = NB_MAXIMUM_LANA;
}

WASM_EXPORT uint32_t nb_get_signature(uint32_t which) {
    switch (which) {
        case 0u: return FCB_SIGNATURE;
        case 1u: return LANA_INFO_SIGNATURE;
        case 2u: return AB_SIGNATURE;
        case 3u: return CB_SIGNATURE;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t nb_get_limits(uint32_t which) {
    switch (which) {
        case 0u: return NB_MAXIMUM_LANA;
        case 1u: return NB_MAXIMUM_ADDRESS;
        case 2u: return NB_MAXIMUM_CONNECTION;
        case 3u: return NB_MAX_LANA_SLOTS;
        case 4u: return NCBNAMSZ;
        case 5u: return NB_DEFAULT_IO_STACKSIZE;
        default: return 0u;
    }
}

/* ------------------------------------------------------------------ */
/* Public exports: error mapping & classifiers (error.c, nb30.h)      */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nb_make_nb_error(uint32_t nt_status) {
    uint32_t i;
    for (i = 0u; i < (uint32_t)NUM_NB_ERRORS; i++) {
        if (g_nb_error_map[i].nt_status == nt_status) {
            return (uint32_t)g_nb_error_map[i].nb_error;
        }
    }
    return NRC_SYSTEM;
}

WASM_EXPORT uint32_t nb_error_map_count(void) {
    return (uint32_t)NUM_NB_ERRORS;
}

WASM_EXPORT uint32_t nb_ncb_complete(uint32_t current_retcode, uint32_t new_retcode) {
    /* Mirrors NCB_COMPLETE in net/netbios/sys/nb.h: only write when NRC_PENDING. */
    if ((current_retcode & 0xFFu) == NRC_PENDING) {
        return new_retcode & 0xFFu;
    }
    return current_retcode & 0xFFu;
}

WASM_EXPORT uint32_t nb_is_async_command(uint32_t cmd) {
    return ((cmd & ASYNCH) != 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t nb_classify_command(uint32_t cmd) {
    uint32_t base = cmd & (uint32_t)(~ASYNCH) & 0xFFu;
    switch (base) {
        case NCBCALL:
        case NCBLISTEN:
        case NCBHANGUP:
            return NB_CAT_SESSION;
        case NCBSEND:
        case NCBRECV:
        case NCBRECVANY:
        case NCBCHAINSEND:
        case NCBSENDNA:
        case NCBCHAINSENDNA:
            return NB_CAT_DATA;
        case NCBDGSEND:
        case NCBDGRECV:
        case NCBDGSENDBC:
        case NCBDGRECVBC:
            return NB_CAT_DATAGRAM;
        case NCBADDNAME:
        case NCBDELNAME:
        case NCBADDGRNAME:
        case NCBFINDNAME:
            return NB_CAT_NAME;
        case NCBRESET:
        case NCBASTAT:
        case NCBSSTAT:
        case NCBCANCEL:
        case NCBENUM:
        case NCBUNLINK:
        case NCBLANSTALERT:
        case NCBACTION:
        case NCBTRACE:
            return NB_CAT_ADMIN;
        case NCALLNIU:
        case NCBQUICKADDNAME:
        case NCBQUICKADDGRNAME:
        case NCBADDBROADCAST:
        case NCBADDRESERVED:
            return NB_CAT_PRIVATE;
        default:
            return NB_CAT_UNKNOWN;
    }
}

WASM_EXPORT uint32_t nb_is_valid_command(uint32_t cmd) {
    return (nb_classify_command(cmd) != NB_CAT_UNKNOWN) ? 1u : 0u;
}

WASM_EXPORT uint32_t nb_is_error_retcode(uint32_t retcode) {
    uint32_t rc = retcode & 0xFFu;
    if (rc == NRC_GOODRET || rc == NRC_PENDING) {
        return 0u;
    }
    return 1u;
}

WASM_EXPORT uint32_t nb_is_retryable_retcode(uint32_t retcode) {
    uint32_t rc = retcode & 0xFFu;
    return (rc == NRC_IFBUSY || rc == NRC_TOOMANY || rc == NRC_PENDING) ? 1u : 0u;
}

WASM_EXPORT uint32_t nb_is_session_fatal_retcode(uint32_t retcode) {
    uint32_t rc = retcode & 0xFFu;
    return (rc == NRC_SCLOSED || rc == NRC_SABORT || rc == NRC_CMDTMO) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* Public exports: 16-byte NetBIOS name helpers                       */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nb_name_buf_ptr(uint32_t slot) {
    if (slot == 0u) {
        return (uint32_t)(unsigned long)g_name_a;
    }
    if (slot == 1u) {
        return (uint32_t)(unsigned long)g_name_b;
    }
    return 0u;
}

WASM_EXPORT uint32_t nb_format_name_slot(uint32_t slot, uint32_t src_len, uint32_t suffix) {
    uint8_t *buf = (slot == 0u) ? g_name_a : (slot == 1u ? g_name_b : (uint8_t *)0);
    if (!buf) {
        return 0u;
    }
    /* Format in place safely via a tiny static temp buffer. */
    {
        uint8_t tmp[NCBNAMSZ];
        nb_copy_bytes(tmp, buf, NCBNAMSZ);
        nb_format_name(buf, tmp, src_len, suffix);
    }
    return 1u;
}

WASM_EXPORT uint32_t nb_compare_name_slots(void) {
    return nb_names_equal(g_name_a, g_name_b);
}

WASM_EXPORT uint32_t nb_name_is_wildcard(uint32_t slot) {
    const uint8_t *buf = (slot == 0u) ? g_name_a : (slot == 1u ? g_name_b : (const uint8_t *)0);
    if (!buf) {
        return 0u;
    }
    /* address.c: NbAddName/NbDeleteName reject leading '*' or '\0'. */
    return (buf[0] == (uint8_t)'*' || buf[0] == 0u) ? 1u : 0u;
}

/* ------------------------------------------------------------------ */
/* Public exports: LANA lifecycle (nbconst.h, nbtypes.h, error.c)     */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nb_lana_init(uint32_t lana_num, uint32_t max_names, uint32_t max_sessions) {
    uint32_t i;
    struct nb_lana *plana;
    if (lana_num > NB_MAXIMUM_LANA) {
        g_stat_errors++;
        return NRC_BRIDGE;
    }
    plana = nb_find_lana(lana_num);
    if (!plana) {
        for (i = 0u; i < NB_MAX_LANA_SLOTS; i++) {
            if (!g_lanas[i].used) {
                plana = &g_lanas[i];
                break;
            }
        }
        if (!plana) {
            g_stat_errors++;
            return NRC_NORES;
        }
    }
    nb_zero_bytes((uint8_t *)plana, (uint32_t)sizeof(struct nb_lana));
    plana->signature = LANA_INFO_SIGNATURE;
    plana->status = NB_INITIALIZED;
    plana->used = 1u;
    plana->lana_num = (uint8_t)lana_num;

    if (max_names == 0u || max_names > (NB_MAXIMUM_ADDRESS - 2u)) {
        plana->max_addresses = (uint8_t)(NB_MAXIMUM_ADDRESS - 2u);
    } else {
        plana->max_addresses = (uint8_t)max_names;
    }
    if (max_sessions == 0u || max_sessions > NB_MAXIMUM_CONNECTION) {
        plana->max_connections = (uint8_t)NB_MAXIMUM_CONNECTION;
    } else {
        plana->max_connections = (uint8_t)max_sessions;
    }

    /* address.c/connect.c: normal names start at 2, connections start at 1. */
    plana->next_address = 2u;
    plana->address_count = 0u;
    plana->next_connection = 1u;
    plana->connection_count = 0u;
    plana->lan_alert_count = 0u;
    return NRC_GOODRET;
}

WASM_EXPORT uint32_t nb_lana_set_status(uint32_t lana_num, uint32_t new_status) {
    struct nb_lana *plana = nb_find_lana(lana_num);
    if (!plana) {
        return NRC_BRIDGE;
    }
    if (new_status < NB_INITIALIZING || new_status > NB_ABANDONED) {
        return NRC_ILLCMD;
    }
    plana->status = new_status;
    return NRC_GOODRET;
}

WASM_EXPORT uint32_t nb_lana_get_status(uint32_t lana_num) {
    struct nb_lana *plana = nb_find_lana(lana_num);
    if (!plana) {
        return 0u;
    }
    return plana->status;
}

WASM_EXPORT uint32_t nb_lana_enum(void) {
    uint32_t i;
    uint32_t count = 0u;
    for (i = 0u; i < NB_MAX_LANA_SLOTS; i++) {
        if (g_lanas[i].used && g_lanas[i].status == NB_INITIALIZED) {
            g_lana_enum_out[1u + count] = g_lanas[i].lana_num;
            count++;
        }
    }
    g_lana_enum_out[0] = (uint8_t)count;
    return count;
}

WASM_EXPORT uint32_t nb_lana_enum_ptr(void) {
    return (uint32_t)(unsigned long)g_lana_enum_out;
}

/* LAN Status Alert queue helpers mirroring error.c */
WASM_EXPORT uint32_t nb_lan_status_alert_queue(uint32_t lana_num) {
    struct nb_lana *plana;
    if (lana_num > g_stat_max_lana) {
        return NRC_BRIDGE;
    }
    plana = nb_find_active_lana(lana_num);
    if (!plana) {
        return NRC_SNUMOUT;
    }
    plana->lan_alert_count++;
    return NRC_PENDING;
}

WASM_EXPORT uint32_t nb_lan_status_alert_cancel(uint32_t lana_num) {
    struct nb_lana *plana;
    if (lana_num > g_stat_max_lana) {
        return NRC_BRIDGE;
    }
    plana = nb_find_active_lana(lana_num);
    if (!plana) {
        return NRC_SNUMOUT;
    }
    if (plana->lan_alert_count == 0u) {
        return NRC_CANOCCR;
    }
    plana->lan_alert_count--;
    return NRC_GOODRET;
}

WASM_EXPORT uint32_t nb_tdi_error_notify(uint32_t lana_num, uint32_t nt_status) {
    struct nb_lana *plana = nb_find_active_lana(lana_num);
    uint32_t completed;
    if (!plana) {
        return 0u;
    }
    completed = plana->lan_alert_count;
    plana->lan_alert_count = 0u;
    g_stat_alerts_completed += completed;
    /* Pack mapped NRC code in high byte? Keep simple: return count; caller can call nb_make_nb_error. */
    (void)nt_status;
    return completed;
}

/* ------------------------------------------------------------------ */
/* Public exports: address table (address.c)                          */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nb_add_name(uint32_t lana_num, uint32_t cmd, uint32_t name_slot, uint32_t out_num_ptr) {
    struct nb_lana *plana;
    uint32_t base = cmd & (uint32_t)(~ASYNCH) & 0xFFu;
    const uint8_t *name = (name_slot == 0u) ? g_name_a : (name_slot == 1u ? g_name_b : (const uint8_t *)0);
    uint32_t index;
    uint32_t i;
    uint8_t flags;

    if (!name) {
        g_stat_errors++;
        return NRC_BADDR;
    }
    plana = nb_find_active_lana(lana_num);
    if (!plana) {
        g_stat_errors++;
        return NRC_BRIDGE;
    }
    if (base == NCBADDRESERVED) {
        index = 1u;
        flags = (uint8_t)(REGISTERED | UNIQUE_NAME);
    } else if (base == NCBADDBROADCAST) {
        index = NB_MAXIMUM_ADDRESS;
        flags = (uint8_t)(REGISTERED | GROUP_NAME);
    } else {
        /* NbAddName rejects leading '*' or '\0' with NRC_NOWILD. */
        if (name[0] == (uint8_t)'*' || name[0] == 0u) {
            g_stat_errors++;
            return NRC_NOWILD;
        }
        /* Reject duplicate existing name (FindAb check in address.c). */
        for (i = 0u; i <= NB_MAXIMUM_ADDRESS; i++) {
            if (plana->ab[i].used && nb_names_equal(plana->ab[i].name, name)) {
                g_stat_errors++;
                return NRC_DUPNAME;
            }
        }
        if (plana->address_count >= (uint32_t)plana->max_addresses) {
            g_stat_errors++;
            return NRC_NAMTFUL;
        }
        index = plana->next_address;
        if (index < 2u || index >= NB_MAXIMUM_ADDRESS) {
            index = 2u;
        }
        for (i = 0u; i < (NB_MAXIMUM_ADDRESS - 2u); i++) {
            if (!plana->ab[index].used) {
                break;
            }
            index++;
            if (index >= NB_MAXIMUM_ADDRESS) {
                index = 2u;
            }
        }
        if (plana->ab[index].used) {
            g_stat_errors++;
            return NRC_DUPNAME;
        }
        if (base == NCBADDNAME || base == NCBQUICKADDNAME) {
            flags = (uint8_t)(REGISTERED | UNIQUE_NAME);
        } else if (base == NCBADDGRNAME || base == NCBQUICKADDGRNAME) {
            flags = (uint8_t)(REGISTERED | GROUP_NAME);
        } else {
            g_stat_errors++;
            return NRC_ILLCMD;
        }
    }

    if (plana->ab[index].used) {
        g_stat_errors++;
        return NRC_DUPNAME;
    }

    plana->ab[index].signature = AB_SIGNATURE;
    plana->ab[index].current_users = 1u;
    plana->ab[index].used = 1u;
    plana->ab[index].name_number = (uint8_t)index;
    plana->ab[index].status = flags;
    plana->ab[index].name_length = (uint8_t)NCBNAMSZ;
    nb_copy_bytes(plana->ab[index].name, name, NCBNAMSZ);

    if (base != NCBADDRESERVED && base != NCBADDBROADCAST) {
        plana->address_count++;
        plana->next_address = index + 1u;
        if (plana->next_address >= NB_MAXIMUM_ADDRESS) {
            plana->next_address = 2u;
        }
    }

    if (out_num_ptr != 0u) {
        uint8_t *out = (uint8_t *)(unsigned long)out_num_ptr;
        *out = (uint8_t)index;
    }
    g_stat_adds++;
    return NRC_GOODRET;
}

WASM_EXPORT uint32_t nb_find_ab_by_name(uint32_t lana_num, uint32_t name_slot) {
    struct nb_lana *plana = nb_find_active_lana(lana_num);
    const uint8_t *name = (name_slot == 0u) ? g_name_a : (name_slot == 1u ? g_name_b : (const uint8_t *)0);
    uint32_t i;
    if (!plana || !name) {
        return 0xFFFFFFFFu;
    }
    for (i = 0u; i <= NB_MAXIMUM_ADDRESS; i++) {
        if (plana->ab[i].used && nb_names_equal(plana->ab[i].name, name)) {
            if ((plana->ab[i].status & 0x07u) != REGISTERED) {
                return 0xFFFFFFFFu;
            }
            return i;
        }
    }
    return 0xFFFFFFFFu;
}

WASM_EXPORT uint32_t nb_find_ab_by_num(uint32_t lana_num, uint32_t cmd, uint32_t name_num) {
    struct nb_lana *plana = nb_find_active_lana(lana_num);
    uint32_t base = cmd & (uint32_t)(~ASYNCH) & 0xFFu;
    if (!plana) {
        return NRC_BRIDGE;
    }
    if (name_num < NB_MAXIMUM_ADDRESS &&
        plana->ab[name_num].used &&
        (plana->ab[name_num].status & 0x07u) == REGISTERED) {
        return NRC_GOODRET;
    }
    /* address.c FindAbUsingNum special allowance for address 255 */
    if (name_num == NB_MAXIMUM_ADDRESS &&
        plana->ab[NB_MAXIMUM_ADDRESS].used &&
        (base == NCBRECVANY || base == NCBDGRECVBC ||
         base == NCBDGSENDBC || base == NCBDGRECV)) {
        return NRC_GOODRET;
    }
    return NRC_ILLNN;
}

WASM_EXPORT uint32_t nb_delete_name(uint32_t lana_num, uint32_t name_slot) {
    struct nb_lana *plana = nb_find_active_lana(lana_num);
    const uint8_t *name = (name_slot == 0u) ? g_name_a : (name_slot == 1u ? g_name_b : (const uint8_t *)0);
    uint32_t i;

    if (!name) {
        g_stat_errors++;
        return NRC_BADDR;
    }
    if (name[0] == (uint8_t)'*' || name[0] == 0u) {
        g_stat_errors++;
        return NRC_NOWILD;
    }
    if (!plana) {
        g_stat_errors++;
        return NRC_BRIDGE;
    }
    for (i = 0u; i <= NB_MAXIMUM_ADDRESS; i++) {
        if (plana->ab[i].used && nb_names_equal(plana->ab[i].name, name)) {
            if (i == 0u || i == NB_MAXIMUM_ADDRESS) {
                g_stat_errors++;
                return NRC_NAMERR;
            }
            if ((plana->ab[i].status & 0x07u) != REGISTERED) {
                g_stat_errors++;
                return NRC_TOOMANY;
            }
            if (nb_has_active_session_on_name(plana, i)) {
                plana->ab[i].status = (uint8_t)((plana->ab[i].status & GROUP_NAME) | DEREGISTERED);
                return NRC_ACTSES;
            }
            plana->ab[i].status = (uint8_t)((plana->ab[i].status & GROUP_NAME) | DEREGISTERED);
            nb_deref_ab(plana, i);
            g_stat_dels++;
            return NRC_GOODRET;
        }
    }
    g_stat_errors++;
    return NRC_NOWILD;
}

/* ------------------------------------------------------------------ */
/* Public exports: session / connection state machine (connect.c)     */
/* ------------------------------------------------------------------ */

static uint32_t nb_new_cb(uint32_t lana_num, uint32_t local_name_slot, uint32_t remote_name_slot,
                          uint32_t rto, uint32_t sto, uint32_t initial_state, uint32_t out_lsn_ptr) {
    struct nb_lana *plana = nb_find_active_lana(lana_num);
    uint32_t local_idx;
    uint32_t lsn;
    uint32_t i;
    const uint8_t *remote = (remote_name_slot == 0u) ? g_name_a : (remote_name_slot == 1u ? g_name_b : (const uint8_t *)0);

    if (!plana) {
        g_stat_errors++;
        return NRC_BRIDGE;
    }
    if (!remote) {
        g_stat_errors++;
        return NRC_BADDR;
    }
    if (plana->connection_count >= (uint32_t)plana->max_connections) {
        g_stat_errors++;
        return NRC_LOCTFUL;
    }
    local_idx = nb_find_ab_by_name(lana_num, local_name_slot);
    if (local_idx == 0xFFFFFFFFu) {
        g_stat_errors++;
        return NRC_NOWILD;
    }

    lsn = plana->next_connection;
    if (lsn == 0u || lsn > NB_MAXIMUM_CONNECTION) {
        lsn = 1u;
    }
    for (i = 0u; i < NB_MAXIMUM_CONNECTION; i++) {
        if (!plana->cb[lsn].used) {
            break;
        }
        lsn++;
        if (lsn > NB_MAXIMUM_CONNECTION) {
            lsn = 1u;
        }
    }
    if (plana->cb[lsn].used) {
        g_stat_errors++;
        return NRC_LOCTFUL;
    }

    plana->ab[local_idx].current_users++;
    plana->connection_count++;
    plana->next_connection = lsn + 1u;
    if (plana->next_connection > NB_MAXIMUM_CONNECTION) {
        plana->next_connection = 1u;
    }

    plana->cb[lsn].signature = CB_SIGNATURE;
    plana->cb[lsn].used = 1u;
    plana->cb[lsn].session_number = (uint8_t)lsn;
    plana->cb[lsn].local_name_num = (uint8_t)local_idx;
    plana->cb[lsn].status = (uint8_t)initial_state;
    plana->cb[lsn].disconnect_reported = 0u;
    plana->cb[lsn].recv_timeout = (uint8_t)(rto & 0xFFu);
    plana->cb[lsn].send_timeout = (uint8_t)(sto & 0xFFu);
    plana->cb[lsn].hangup_ticks = 0u;
    plana->cb[lsn].pending_sends = 0u;
    plana->cb[lsn].pending_recvs = 0u;
    nb_copy_bytes(plana->cb[lsn].remote_name, remote, NCBNAMSZ);

    if (out_lsn_ptr != 0u) {
        uint8_t *out = (uint8_t *)(unsigned long)out_lsn_ptr;
        *out = (uint8_t)lsn;
    }
    return NRC_GOODRET;
}

WASM_EXPORT uint32_t nb_call(uint32_t lana_num, uint32_t local_slot, uint32_t remote_slot,
                             uint32_t rto, uint32_t sto, uint32_t out_lsn_ptr) {
    uint32_t rc = nb_new_cb(lana_num, local_slot, remote_slot, rto, sto, CALL_PENDING, out_lsn_ptr);
    if (rc == NRC_GOODRET) {
        g_stat_calls++;
    }
    return rc;
}

WASM_EXPORT uint32_t nb_listen(uint32_t lana_num, uint32_t local_slot, uint32_t remote_slot,
                               uint32_t rto, uint32_t sto, uint32_t out_lsn_ptr) {
    uint32_t rc = nb_new_cb(lana_num, local_slot, remote_slot, rto, sto, LISTEN_OUTSTANDING, out_lsn_ptr);
    if (rc == NRC_GOODRET) {
        g_stat_listens++;
    }
    return rc;
}

WASM_EXPORT uint32_t nb_call_complete(uint32_t lana_num, uint32_t lsn, uint32_t nt_status) {
    struct nb_lana *plana = nb_find_active_lana(lana_num);
    struct nb_cb *pcb;
    if (!plana) {
        return NRC_BRIDGE;
    }
    if (lsn == 0u || lsn > NB_MAXIMUM_CONNECTION || !plana->cb[lsn].used) {
        return NRC_SNUMOUT;
    }
    pcb = &plana->cb[lsn];
    if (pcb->status == HANGUP_PENDING) {
        return NRC_GOODRET;
    }
    if (nt_status == NT_STATUS_SUCCESS) {
        pcb->status = SESSION_ESTABLISHED;
        return NRC_GOODRET;
    }
    pcb->status = SESSION_ABORTED;
    g_stat_aborts++;
    return nb_make_nb_error(nt_status);
}

WASM_EXPORT uint32_t nb_session_set_pending_sends(uint32_t lana_num, uint32_t lsn, uint32_t count) {
    struct nb_lana *plana = nb_find_active_lana(lana_num);
    if (!plana) {
        return NRC_BRIDGE;
    }
    if (lsn == 0u || lsn > NB_MAXIMUM_CONNECTION || !plana->cb[lsn].used) {
        return NRC_SNUMOUT;
    }
    plana->cb[lsn].pending_sends = (uint8_t)(count & 0xFFu);
    return NRC_GOODRET;
}

WASM_EXPORT uint32_t nb_hangup(uint32_t lana_num, uint32_t lsn) {
    struct nb_lana *plana = nb_find_active_lana(lana_num);
    struct nb_cb *pcb;
    uint32_t local_name_num;
    if (!plana) {
        return NRC_BRIDGE;
    }
    if (lsn == 0u || lsn > NB_MAXIMUM_CONNECTION || !plana->cb[lsn].used) {
        /* connect.c NbHangup returns NRC_GOODRET if connection is already gone. */
        return NRC_GOODRET;
    }
    pcb = &plana->cb[lsn];
    if (pcb->status == SESSION_ABORTED || pcb->status == HANGUP_PENDING) {
        return NRC_SCLOSED;
    }
    if (pcb->status != SESSION_ESTABLISHED) {
        return NRC_TOOMANY;
    }
    pcb->status = HANGUP_PENDING;
    pcb->disconnect_reported = 1u;
    g_stat_hangups++;

    /* connect.c CleanupCb delays hangup up to 40 ticks (20s) when sends are pending. */
    if (pcb->pending_sends > 0u) {
        pcb->hangup_ticks = NB_HANGUP_DELAY_TICKS;
        return NRC_PENDING;
    }

    local_name_num = (uint32_t)pcb->local_name_num;
    nb_zero_bytes((uint8_t *)pcb, (uint32_t)sizeof(struct nb_cb));
    if (plana->connection_count > 0u) {
        plana->connection_count--;
    }
    nb_deref_ab(plana, local_name_num);
    return NRC_GOODRET;
}

WASM_EXPORT uint32_t nb_get_session_state(uint32_t lana_num, uint32_t lsn) {
    struct nb_lana *plana = nb_find_active_lana(lana_num);
    if (!plana || lsn == 0u || lsn > NB_MAXIMUM_CONNECTION || !plana->cb[lsn].used) {
        return 0u;
    }
    return (uint32_t)plana->cb[lsn].status;
}

/* ------------------------------------------------------------------ */
/* Public exports: stats                                              */
/* ------------------------------------------------------------------ */

WASM_EXPORT uint32_t nb_get_lana_stat(uint32_t lana_num, uint32_t which) {
    struct nb_lana *plana = nb_find_lana(lana_num);
    if (!plana) {
        return 0u;
    }
    switch (which) {
        case 0u: return plana->address_count;
        case 1u: return plana->connection_count;
        case 2u: return plana->lan_alert_count;
        case 3u: return (uint32_t)plana->max_addresses;
        case 4u: return (uint32_t)plana->max_connections;
        case 5u: return plana->status;
        default: return 0u;
    }
}

WASM_EXPORT uint32_t nb_get_global_stat(uint32_t which) {
    switch (which) {
        case 0u: return g_stat_adds;
        case 1u: return g_stat_dels;
        case 2u: return g_stat_calls;
        case 3u: return g_stat_listens;
        case 4u: return g_stat_hangups;
        case 5u: return g_stat_aborts;
        case 6u: return g_stat_errors;
        case 7u: return g_stat_alerts_completed;
        default: return 0u;
    }
}
