/*
 * NT 5.1 Bowser (bowser.sys) Computer Browser election and announcement helpers.
 * Freestanding C to WASM32 port with zero imports.
 *
 * Source references (Windows XP SP1):
 *   base/fs/rdr2/bowser/bowelect.h
 *   base/fs/rdr2/bowser/bowelect.c
 *   base/fs/rdr2/bowser/announce.h
 *   base/fs/rdr2/bowser/announce.c
 *   base/fs/rdr2/bowser/bowtdi.h
 *   base/fs/rdr2/bowser/bowdata.h
 *   base/fs/rdr2/bowser/bowtypes.h
 *   base/fs/rdr2/bowser/receive.c
 *   base/fs/rdr2/bowser/bowser.h
 *   public/internal/net/inc/hostannc.h
 *   public/sdk/inc/ntddbrow.h
 *   public/sdk/inc/lmserver.h
 */

typedef unsigned char uint8_t;
typedef unsigned short uint16_t;
typedef unsigned int uint32_t;
typedef int int32_t;

#define WASM_EXPORT __attribute__((visibility("default")))

/* bowtypes.h: structure signatures */
#define STRUCTURE_SIGNATURE_TRANSPORT       0x0002u
#define STRUCTURE_SIGNATURE_VIEW_BUFFER     0x0004u
#define STRUCTURE_SIGNATURE_ANNOUNCE_ENTRY  0x0005u
#define STRUCTURE_SIGNATURE_PAGED_TRANSPORT 0x0008u

/* ntddbrow.h: browser protocol version */
#define BROWSER_ELECTION_VERSION 0x0001u
#define BROWSER_VERSION_MAJOR    0x01u
#define BROWSER_VERSION_MINOR    0x0Fu
#define BROWSER_VERSION_PACKED   ((BROWSER_VERSION_MAJOR << 8) | BROWSER_VERSION_MINOR)

/* bowelect.h: election timer constants (milliseconds) */
#define MASTER_ELECTION_DELAY     100u
#define BACKUP_ELECTION_DELAY_MIN 200u
#define BACKUP_ELECTION_DELAY_MAX 600u
#define ELECTION_DELAY_MIN        800u
#define ELECTION_DELAY_MAX        3000u
#define ELECTION_RESPONSE_MIN     200u
#define ELECTION_RESPONSE_MAX     900u
#define ELECTION_RESEND_DELAY     1000u
#define ELECTION_COUNT            4u
#define ELECTION_MAX              30u
#define ELECTION_EXEMPT_TIME      (ELECTION_DELAY_MAX + (ELECTION_RESEND_DELAY * ELECTION_COUNT) * 2u)
#define FIND_MASTER_WAIT          (ELECTION_DELAY_MAX + ELECTION_RESEND_DELAY * (ELECTION_COUNT + 2u))
#define FIND_MASTER_DELAY         1500u
#define FIND_MASTER_COUNT         6u
#define TRANSPORT_BIND_TIME       3000u
#define ELECTION_TIME             ((ELECTION_DELAY_MAX * ELECTION_COUNT) + TRANSPORT_BIND_TIME)

/* bowdata.h: announcement and backup sizing constants */
#define SERVERS_PER_BACKUP      32u
#define MIN_CONFIGURED_BROWSERS 1u
#define HOST_ANNOUNCEMENT_AGE   3u

/* announce.h: entry flags */
#define ANNOUNCE_OLD_BACKUP 0x00000001u

/* Name and comment length bounds (lmcons.h / announce.h) */
#define NETBIOS_NAME_LEN  16u
#define LM20_CNLEN        15u
#define LM20_MAXCOMMENTSZ 256u

/* hostannc.h: mailslot opcodes (MAILSLOTTYPE) */
#define MS_OPCODE_ILLEGAL              0u
#define MS_OPCODE_HOST_ANNOUNCEMENT    1u
#define MS_OPCODE_ANNOUNCEMENT_REQUEST 2u
#define MS_OPCODE_INTERROGATE_INFO_REQ 3u
#define MS_OPCODE_RELOGON_REQUEST      4u
#define MS_OPCODE_ELECTION             8u
#define MS_OPCODE_GET_BACKUP_LIST_REQ  9u
#define MS_OPCODE_GET_BACKUP_LIST_RESP 10u
#define MS_OPCODE_BECOME_BACKUP        11u
#define MS_OPCODE_WKGROUP_ANNOUNCEMENT 12u
#define MS_OPCODE_MASTER_ANNOUNCEMENT  13u
#define MS_OPCODE_RESET_BROWSER_STATE  14u
#define MS_OPCODE_LOCAL_MASTER_ANNC    15u
#define MS_OPCODE_MAX                  16u

/* hostannc.h: opcode classification bits */
#define OPCODE_CLASS_INVALID   0u
#define OPCODE_CLASS_ANNOUNCE  1u
#define OPCODE_CLASS_ELECTION  2u
#define OPCODE_CLASS_BACKUP    4u
#define OPCODE_CLASS_CONTROL   8u
#define OPCODE_CLASS_DOMAIN    16u
#define OPCODE_CLASS_HANDLED   32u

/* hostannc.h: election criteria masks */
#define ELECTION_CR_OSTYPE   0xFF000000u
#define ELECTION_CR_OSWFW    0x01000000u
#define ELECTION_CR_WIN_NT   0x10000000u
#define ELECTION_CR_LM_NT    0x20000000u
#define ELECTION_CR_REVISION 0x00FFFF00u
#define ELECTION_CR_DESIRE   0x000000FFu
#define ELECTION_MAKE_REV(maj, min) ((((maj) & 0xFFu) << 16) | (((min) & 0xFFu) << 8))

/* hostannc.h: election desirability bits */
#define ELECTION_DESIRE_AM_BACKUP   0x00000001u
#define ELECTION_DESIRE_AM_CFG_BKP  0x00000002u
#define ELECTION_DESIRE_AM_MASTER   0x00000004u
#define ELECTION_DESIRE_AM_DOMMSTR  0x00000008u
#define ELECTION_DESIRE_WINS_CLIENT 0x00000020u
#define ELECTION_DESIRE_AM_PSEUDO   0x00000040u
#define ELECTION_DESIRE_AM_PDC      0x00000080u

/* hostannc.h: ResetState options */
#define RESET_STATE_STOP_MASTER 0x01u
#define RESET_STATE_CLEAR_ALL   0x02u
#define RESET_STATE_STOP        0x04u

/* lmserver.h: server type bits used by bowser */
#define SV_TYPE_NT                0x00001000u
#define SV_TYPE_POTENTIAL_BROWSER 0x00010000u
#define SV_TYPE_BACKUP_BROWSER    0x00020000u
#define SV_TYPE_MASTER_BROWSER    0x00040000u
#define SV_TYPE_DOMAIN_MASTER     0x00080000u
#define SV_TYPE_DOMAIN_ENUM       0x80000000u

/* ntddbrow.h: pseudo browser levels */
#define BROWSER_NON_PSEUDO         0u
#define BROWSER_SEMI_PSEUDO_NO_DMB 1u
#define BROWSER_PSEUDO             2u

/* bowtdi.h: BROWSERROLE */
#define ROLE_NONE             0u
#define ROLE_POTENTIAL_BACKUP 1u
#define ROLE_BACKUP           2u
#define ROLE_MASTER           3u

/* bowtdi.h: ELECTIONROLE */
#define ELECT_STATE_IDLE                0u
#define ELECT_STATE_ELECTION_IN_PROG    1u
#define ELECT_STATE_RUNNING_ELECTION    2u
#define ELECT_STATE_DEAF_TO_ELECTIONS   3u

/* bowelect.c: transport flag */
#define ELECT_LOST_LAST_ELECTION 0x00000001u

/* Return codes */
#define BOWSER_OK               0u
#define BOWSER_ERR_INVALID_ARG  1u
#define BOWSER_ERR_TOO_SMALL    2u
#define BOWSER_ERR_BAD_NAME     3u
#define BOWSER_ERR_BAD_COMMENT  4u
#define BOWSER_ERR_IGNORED      5u
#define BOWSER_ERR_TABLE_FULL   6u
#define BOWSER_ERR_DISABLED     7u

/* announce.c: CommentPointer signature for NT/WinBALL browse announcements */
#define BROWSE_COMMENT_SIG 0xAA55u

/* Wire packet offsets (hostannc.h, excluding leading 1-byte opcode) */
#define OFF_REQUEST_ELECTION_SERVER_NAME 13u /* Version(1)+Criteria(4)+TimeUp(4)+MustBeZero(4) */
#define OFF_HOST_ANNC_NAME_COMMENT        9u /* Pad(1)+Type(4)+Maj(1)+Min(1)+Periodicity(2) */
#define OFF_BROWSE_ANNC_SERVER_NAME       5u /* UpdateCount(1)+Periodicity(4) */
#define OFF_BROWSE_ANNC_COMMENT          31u /* +ServerName(16)+Maj(1)+Min(1)+Type(4)+CommentPtr(4) */

#define PACKET_BUF_SIZE   512u
#define ANNOUNCE_MAX_ENTS 32u

struct announce_slot {
    uint16_t signature;
    uint16_t browser_version;
    uint32_t expiration_sec;
    uint32_t serial_id;
    uint32_t server_type;
    uint32_t flags;
    uint16_t periodicity_sec;
    uint8_t ver_major;
    uint8_t ver_minor;
    uint8_t used;
    uint8_t pad[3];
    uint8_t server_name[NETBIOS_NAME_LEN + 1u];
    uint8_t server_comment[64];
};

static uint8_t g_packet_buf[PACKET_BUF_SIZE];
static uint8_t g_name_buf[NETBIOS_NAME_LEN + 4u];
static uint8_t g_comment_buf[LM20_MAXCOMMENTSZ + 4u];
static uint8_t g_computer_name[NETBIOS_NAME_LEN + 1u];
static uint8_t g_domain_name[NETBIOS_NAME_LEN + 1u];
static uint32_t g_computer_name_len;
static uint32_t g_domain_name_len;

static struct announce_slot g_table[ANNOUNCE_MAX_ENTS];
static uint32_t g_table_count;
static uint32_t g_next_serial;

/* Config / state (bowdata.h & bowtdi.h) */
static uint32_t g_is_lanman_nt;
static uint32_t g_is_pdc;
static uint32_t g_maintain_server_list;
static uint32_t g_wannish;
static uint32_t g_disabled_transport;
static uint32_t g_pseudo_level;
static uint32_t g_service_status;

static uint32_t g_role;
static uint32_t g_election_state;
static uint32_t g_election_criteria;
static uint32_t g_election_count;
static uint32_t g_elections_sent;
static uint32_t g_uptime_ms;
static uint32_t g_next_election_ms;
static uint32_t g_time_last_lost_ms;
static uint32_t g_last_election_seen_ms;
static uint32_t g_last_delay_ms;
static uint32_t g_elect_flags;
static uint32_t g_rng_state;

/* Parsed packet outputs */
static uint32_t g_parsed_opcode;
static uint32_t g_parsed_version;
static uint32_t g_parsed_criteria;
static uint32_t g_parsed_uptime;
static uint32_t g_parsed_server_type;
static uint32_t g_parsed_browser_ver;
static uint32_t g_parsed_periodicity_sec;
static uint32_t g_parsed_ver_major;
static uint32_t g_parsed_ver_minor;
static uint32_t g_parsed_update_count;

/* Stats (BOWSER_STATISTICS subset) */
static uint32_t g_stat_elections;
static uint32_t g_stat_server_annc;
static uint32_t g_stat_domain_annc;
static uint32_t g_stat_elections_won;
static uint32_t g_stat_elections_lost;

/* Static byte helpers to avoid compiler memcpy/memset imports */
static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t safe_strlen(const uint8_t *s, uint32_t max_len) {
    uint32_t n = 0;
    while (n < max_len && s[n] != 0) {
        n++;
    }
    return n;
}

static uint32_t is_zero_terminated(const uint8_t *s, uint32_t max_len) {
    uint32_t i;
    for (i = 0; i < max_len; i++) {
        if (s[i] == 0) {
            return 1u;
        }
    }
    return 0u;
}

static int32_t str_cmp_ascii(const uint8_t *a, const uint8_t *b, uint32_t max_len) {
    uint32_t i;
    for (i = 0; i < max_len; i++) {
        uint8_t ca = a[i];
        uint8_t cb = b[i];
        if (ca != cb) {
            return (ca < cb) ? -1 : 1;
        }
        if (ca == 0) {
            return 0;
        }
    }
    return 0;
}

static uint32_t read_le16(const uint8_t *p) {
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8);
}

static uint32_t read_le32(const uint8_t *p) {
    return (uint32_t)p[0] |
           ((uint32_t)p[1] << 8) |
           ((uint32_t)p[2] << 16) |
           ((uint32_t)p[3] << 24);
}

static void write_le16(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
}

static void write_le32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFu);
    p[1] = (uint8_t)((v >> 8) & 0xFFu);
    p[2] = (uint8_t)((v >> 16) & 0xFFu);
    p[3] = (uint8_t)((v >> 24) & 0xFFu);
}

/* Deterministic xorshift32 PRNG replacing BowserRandom */
static uint32_t bowser_random(uint32_t max_val) {
    uint32_t x;
    if (max_val == 0) {
        return 0;
    }
    x = g_rng_state;
    if (x == 0) {
        x = 0x5A3C96E1u;
    }
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    g_rng_state = x;
    return x % max_val;
}

static void clear_announce_table(void) {
    uint32_t i;
    for (i = 0; i < ANNOUNCE_MAX_ENTS; i++) {
        zero_bytes((uint8_t *)&g_table[i], (uint32_t)sizeof(g_table[i]));
    }
    g_table_count = 0;
}

WASM_EXPORT void bowser_init(uint32_t seed) {
    zero_bytes(g_packet_buf, PACKET_BUF_SIZE);
    zero_bytes(g_name_buf, (uint32_t)sizeof(g_name_buf));
    zero_bytes(g_comment_buf, (uint32_t)sizeof(g_comment_buf));
    zero_bytes(g_computer_name, (uint32_t)sizeof(g_computer_name));
    zero_bytes(g_domain_name, (uint32_t)sizeof(g_domain_name));
    g_computer_name_len = 0;
    g_domain_name_len = 0;
    clear_announce_table();
    g_next_serial = 1u;

    g_is_lanman_nt = 0;
    g_is_pdc = 0;
    g_maintain_server_list = 1u;
    g_wannish = 0;
    g_disabled_transport = 0;
    g_pseudo_level = BROWSER_NON_PSEUDO;
    g_service_status = SV_TYPE_POTENTIAL_BROWSER;

    g_role = ROLE_POTENTIAL_BACKUP;
    g_election_state = ELECT_STATE_IDLE;
    g_election_criteria = 0;
    g_election_count = 0;
    g_elections_sent = 0;
    g_uptime_ms = 0;
    g_next_election_ms = 0;
    g_time_last_lost_ms = 0;
    g_last_election_seen_ms = 0;
    g_last_delay_ms = 0;
    g_elect_flags = 0;
    g_rng_state = seed ? seed : 0x13579BDFu;

    g_parsed_opcode = 0;
    g_parsed_version = 0;
    g_parsed_criteria = 0;
    g_parsed_uptime = 0;
    g_parsed_server_type = 0;
    g_parsed_browser_ver = 0;
    g_parsed_periodicity_sec = 0;
    g_parsed_ver_major = 0;
    g_parsed_ver_minor = 0;
    g_parsed_update_count = 0;

    g_stat_elections = 0;
    g_stat_server_annc = 0;
    g_stat_domain_annc = 0;
    g_stat_elections_won = 0;
    g_stat_elections_lost = 0;
}

WASM_EXPORT void bowser_set_config(
    uint32_t is_lanman_nt,
    uint32_t is_pdc,
    uint32_t maintain_server_list,
    uint32_t wannish,
    uint32_t disabled_transport,
    uint32_t pseudo_level,
    uint32_t service_status
) {
    g_is_lanman_nt = is_lanman_nt ? 1u : 0u;
    g_is_pdc = is_pdc ? 1u : 0u;
    g_maintain_server_list = maintain_server_list ? 1u : 0u;
    g_wannish = wannish ? 1u : 0u;
    g_disabled_transport = disabled_transport ? 1u : 0u;
    g_pseudo_level = pseudo_level;
    g_service_status = service_status;
}

WASM_EXPORT void bowser_set_role(uint32_t role) {
    if (role <= ROLE_MASTER) {
        g_role = role;
    }
}

WASM_EXPORT void bowser_set_election_state(uint32_t state) {
    if (state <= ELECT_STATE_DEAF_TO_ELECTIONS) {
        g_election_state = state;
    }
}

/* Copy computer name from g_name_buf (up to LM20_CNLEN bytes) */
WASM_EXPORT uint32_t bowser_commit_computer_name(uint32_t len) {
    if (len > LM20_CNLEN) {
        len = LM20_CNLEN;
    }
    zero_bytes(g_computer_name, (uint32_t)sizeof(g_computer_name));
    copy_bytes(g_computer_name, g_name_buf, len);
    g_computer_name[len] = 0;
    g_computer_name_len = len;
    return len;
}

/* Copy domain name from g_name_buf (up to LM20_CNLEN bytes) */
WASM_EXPORT uint32_t bowser_commit_domain_name(uint32_t len) {
    if (len > LM20_CNLEN) {
        len = LM20_CNLEN;
    }
    zero_bytes(g_domain_name, (uint32_t)sizeof(g_domain_name));
    copy_bytes(g_domain_name, g_name_buf, len);
    g_domain_name[len] = 0;
    g_domain_name_len = len;
    return len;
}

/*
 * BowserSetElectionCriteria (base/fs/rdr2/bowser/bowelect.c)
 * Computes g_election_criteria and g_last_delay_ms for the given uptime and table count.
 */
WASM_EXPORT uint32_t bowser_set_election_criteria(uint32_t uptime_ms, uint32_t extra_table_count) {
    uint32_t criteria;
    uint32_t delay;
    uint32_t total_entries;

    g_elections_sent = 0;
    g_uptime_ms = uptime_ms;

    if (g_is_lanman_nt) {
        criteria = ELECTION_CR_LM_NT;
    } else {
        criteria = ELECTION_CR_WIN_NT;
    }

    criteria |= ELECTION_MAKE_REV(BROWSER_VERSION_MAJOR, BROWSER_VERSION_MINOR);

    total_entries = g_table_count + extra_table_count;
    if (g_maintain_server_list && total_entries != 0) {
        criteria |= ELECTION_DESIRE_AM_CFG_BKP;
    }

    if (g_is_pdc) {
        criteria |= ELECTION_DESIRE_AM_PDC;
        criteria |= ELECTION_DESIRE_AM_DOMMSTR;
    }

    if (g_pseudo_level == BROWSER_PSEUDO || g_pseudo_level == BROWSER_SEMI_PSEUDO_NO_DMB) {
        criteria |= ELECTION_DESIRE_AM_PSEUDO;
    }

    if (g_role == ROLE_MASTER) {
        criteria |= ELECTION_DESIRE_AM_MASTER;
        delay = MASTER_ELECTION_DELAY;
    } else if (g_is_pdc) {
        delay = MASTER_ELECTION_DELAY;
    } else if (g_role == ROLE_BACKUP || g_is_lanman_nt) {
        criteria |= ELECTION_DESIRE_AM_BACKUP;
        delay = BACKUP_ELECTION_DELAY_MIN +
                bowser_random(BACKUP_ELECTION_DELAY_MAX - BACKUP_ELECTION_DELAY_MIN);
    } else {
        delay = ELECTION_DELAY_MIN +
                bowser_random(ELECTION_DELAY_MAX - ELECTION_DELAY_MIN);
    }

    if (g_wannish) {
        criteria |= ELECTION_DESIRE_WINS_CLIENT;
    }

    g_election_criteria = criteria;
    g_last_delay_ms = delay;
    return criteria;
}

/*
 * Election winner comparison from HandleElectionWorker (bowelect.c):
 * Returns 1 if local wins, 0 if remote wins.
 * Note: bowelect.c compares remote->Version < local_version, remote->Criteria < local_criteria,
 * local_uptime > remote_uptime, then strcmp(local_name, remote_name) <= 0.
 */
WASM_EXPORT uint32_t bowser_compare_election(
    uint32_t local_ver,
    uint32_t local_criteria,
    uint32_t local_uptime,
    uint32_t remote_ver,
    uint32_t remote_criteria,
    uint32_t remote_uptime,
    uint32_t local_name_le_remote
) {
    if (remote_ver != local_ver) {
        return (remote_ver < local_ver) ? 1u : 0u;
    }
    if (remote_criteria != local_criteria) {
        return (remote_criteria < local_criteria) ? 1u : 0u;
    }
    if (local_uptime != remote_uptime) {
        return (local_uptime > remote_uptime) ? 1u : 0u;
    }
    return local_name_le_remote ? 1u : 0u;
}

/*
 * BowserLoseElection (base/fs/rdr2/bowser/bowelect.c)
 */
WASM_EXPORT void bowser_lose_election(uint32_t now_ms) {
    g_time_last_lost_ms = now_ms;
    g_election_state = ELECT_STATE_IDLE;
    g_stat_elections_lost += 1u;

    if (g_role == ROLE_MASTER) {
        g_role = ROLE_POTENTIAL_BACKUP;
        clear_announce_table();
    }
}

/*
 * BowserResetState option handler (hostannc.h RESET_STATE_*)
 */
WASM_EXPORT uint32_t bowser_reset_state(uint32_t options) {
    if (options & RESET_STATE_STOP) {
        g_role = ROLE_NONE;
        g_election_state = ELECT_STATE_DEAF_TO_ELECTIONS;
        g_service_status &= ~(SV_TYPE_BACKUP_BROWSER | SV_TYPE_MASTER_BROWSER | SV_TYPE_POTENTIAL_BROWSER);
        clear_announce_table();
        return BOWSER_OK;
    }
    if (options & RESET_STATE_CLEAR_ALL) {
        g_role = ROLE_POTENTIAL_BACKUP;
        g_election_state = ELECT_STATE_IDLE;
        g_elect_flags = 0;
        clear_announce_table();
    }
    if (options & RESET_STATE_STOP_MASTER) {
        if (g_role == ROLE_MASTER) {
            g_role = ROLE_POTENTIAL_BACKUP;
        }
        g_service_status &= ~SV_TYPE_MASTER_BROWSER;
        clear_announce_table();
    }
    return BOWSER_OK;
}

/*
 * BowserStartElection (base/fs/rdr2/bowser/bowelect.c)
 */
WASM_EXPORT uint32_t bowser_start_election(uint32_t now_ms) {
    if (g_disabled_transport) {
        return BOWSER_ERR_DISABLED;
    }
    if (g_election_state == ELECT_STATE_DEAF_TO_ELECTIONS || g_role == ROLE_NONE) {
        return BOWSER_ERR_IGNORED;
    }
    g_election_count = ELECTION_COUNT;
    g_election_state = ELECT_STATE_RUNNING_ELECTION;
    bowser_set_election_criteria(now_ms, 0);
    g_next_election_ms = now_ms + g_last_delay_ms;
    return BOWSER_OK;
}

/*
 * BowserElectMaster timer step (base/fs/rdr2/bowser/bowelect.c)
 * Returns: 0 = waiting/resent, 1 = won election (now Master), 2 = lost (not running)
 */
WASM_EXPORT uint32_t bowser_step_election_timer(uint32_t now_ms) {
    if (g_election_state != ELECT_STATE_RUNNING_ELECTION) {
        bowser_lose_election(now_ms);
        return 2u;
    }
    if (g_election_count != 0) {
        g_election_count -= 1u;
        g_elections_sent += 1u;
        g_next_election_ms = now_ms + ELECTION_RESEND_DELAY;
        return 0u;
    }
    g_election_state = ELECT_STATE_IDLE;
    g_stat_elections_won += 1u;
    if (g_role != ROLE_MASTER) {
        g_role = ROLE_MASTER;
        g_service_status |= SV_TYPE_MASTER_BROWSER;
    }
    return 1u;
}

/*
 * BowserSendElection packet builder (base/fs/rdr2/bowser/bowelect.c)
 * Writes REQUEST_ELECTION (opcode byte + REQUEST_ELECTION_1) to g_packet_buf.
 * Returns total byte length written, or 0 if disabled.
 */
WASM_EXPORT uint32_t bowser_build_election_packet(uint32_t send_actual_info) {
    uint32_t name_len;
    uint32_t browser_mask = SV_TYPE_POTENTIAL_BROWSER | SV_TYPE_BACKUP_BROWSER | SV_TYPE_MASTER_BROWSER;

    if (g_disabled_transport) {
        return 0;
    }

    g_packet_buf[0] = (uint8_t)MS_OPCODE_ELECTION;

    if (send_actual_info && (g_service_status & browser_mask) != 0) {
        g_packet_buf[1] = (uint8_t)BROWSER_ELECTION_VERSION;
        write_le32(&g_packet_buf[2], g_election_criteria);
        write_le32(&g_packet_buf[6], g_uptime_ms);
        write_le32(&g_packet_buf[10], 0u);
        name_len = g_computer_name_len;
        if (name_len > LM20_CNLEN) {
            name_len = LM20_CNLEN;
        }
        if (name_len > 0) {
            copy_bytes(&g_packet_buf[14], g_computer_name, name_len);
        }
        g_packet_buf[14u + name_len] = 0;
    } else {
        /* Dummy election packet (force election without real browser info) */
        g_packet_buf[1] = 0;
        write_le32(&g_packet_buf[2], 0u);
        write_le32(&g_packet_buf[6], 0u);
        write_le32(&g_packet_buf[10], 0u);
        g_packet_buf[14] = 0;
        name_len = 0;
    }

    return 14u + name_len + 1u;
}

/*
 * HandleElectionWorker parser and state machine (base/fs/rdr2/bowser/bowelect.c)
 * Expects full REQUEST_ELECTION packet in g_packet_buf (leading opcode 8 + payload).
 * Returns BOWSER_OK (won/running), BOWSER_ERR_IGNORED (self/dummy/deaf/exempt),
 * or validation error code.
 */
WASM_EXPORT uint32_t bowser_handle_election_packet(uint32_t now_ms, uint32_t packet_len) {
    uint32_t payload_len;
    const uint8_t *payload;
    const uint8_t *srv_name;
    uint32_t ver, criteria, uptime;
    uint32_t delay;
    uint32_t winner;
    uint32_t name_le;

    if (packet_len <= 1u + OFF_REQUEST_ELECTION_SERVER_NAME) {
        return BOWSER_ERR_TOO_SMALL;
    }
    if (g_packet_buf[0] != (uint8_t)MS_OPCODE_ELECTION) {
        return BOWSER_ERR_INVALID_ARG;
    }

    payload = &g_packet_buf[1];
    payload_len = packet_len - 1u;
    srv_name = &payload[OFF_REQUEST_ELECTION_SERVER_NAME];

    if (!is_zero_terminated(srv_name, payload_len - OFF_REQUEST_ELECTION_SERVER_NAME)) {
        return BOWSER_ERR_BAD_NAME;
    }

    g_stat_elections += 1u;
    g_last_election_seen_ms = now_ms;

    ver = payload[0];
    criteria = read_le32(&payload[1]);
    uptime = read_le32(&payload[5]);

    g_parsed_opcode = MS_OPCODE_ELECTION;
    g_parsed_version = ver;
    g_parsed_criteria = criteria;
    g_parsed_uptime = uptime;

    zero_bytes(g_name_buf, (uint32_t)sizeof(g_name_buf));
    {
        uint32_t nlen = safe_strlen(srv_name, NETBIOS_NAME_LEN);
        if (nlen > 0) {
            copy_bytes(g_name_buf, srv_name, nlen);
        }
        g_name_buf[nlen] = 0;
    }

    if (g_election_state == ELECT_STATE_DEAF_TO_ELECTIONS || g_disabled_transport) {
        return BOWSER_ERR_IGNORED;
    }

    if (g_election_state == ELECT_STATE_RUNNING_ELECTION) {
        if (str_cmp_ascii(g_computer_name, srv_name, NETBIOS_NAME_LEN) == 0) {
            return BOWSER_ERR_IGNORED;
        }
        if (criteria == 0 && srv_name[0] == 0) {
            return BOWSER_ERR_IGNORED;
        }
        if (g_role == ROLE_MASTER) {
            delay = bowser_random(MASTER_ELECTION_DELAY);
        } else {
            delay = ELECTION_RESPONSE_MIN +
                    bowser_random(ELECTION_RESPONSE_MAX - ELECTION_RESPONSE_MIN);
        }
        g_last_delay_ms = delay;
    } else {
        bowser_set_election_criteria(now_ms, 0);
        delay = g_last_delay_ms;
    }

    name_le = (str_cmp_ascii(g_domain_name, srv_name, NETBIOS_NAME_LEN) <= 0) ? 1u : 0u;
    winner = bowser_compare_election(
        BROWSER_ELECTION_VERSION,
        g_election_criteria,
        g_uptime_ms,
        ver,
        criteria,
        uptime,
        name_le
    );

    if (!winner) {
        g_elect_flags |= ELECT_LOST_LAST_ELECTION;
    }

    if (!winner || g_elections_sent > ELECTION_MAX) {
        bowser_lose_election(now_ms);
        return BOWSER_ERR_IGNORED;
    }

    g_elect_flags &= ~ELECT_LOST_LAST_ELECTION;

    if (g_election_state != ELECT_STATE_RUNNING_ELECTION) {
        if (g_time_last_lost_ms != 0 && (now_ms - g_time_last_lost_ms) < ELECTION_EXEMPT_TIME) {
            return BOWSER_ERR_IGNORED;
        }
        g_election_state = ELECT_STATE_RUNNING_ELECTION;
        g_next_election_ms = 0;
    }

    g_election_count = ELECTION_COUNT;
    if (g_next_election_ms == 0 || (int32_t)(g_next_election_ms - (g_uptime_ms - now_ms)) > (int32_t)delay) {
        g_next_election_ms = g_uptime_ms + delay;
    }

    return BOWSER_OK;
}

/*
 * Opcode classifier based on BowserDatagramHandlerTable (receive.c) and MAILSLOTTYPE (hostannc.h).
 */
WASM_EXPORT uint32_t bowser_classify_opcode(uint32_t opcode) {
    switch (opcode) {
    case MS_OPCODE_HOST_ANNOUNCEMENT:
    case MS_OPCODE_LOCAL_MASTER_ANNC:
        return OPCODE_CLASS_ANNOUNCE | OPCODE_CLASS_HANDLED;
    case MS_OPCODE_WKGROUP_ANNOUNCEMENT:
        return OPCODE_CLASS_ANNOUNCE | OPCODE_CLASS_DOMAIN | OPCODE_CLASS_HANDLED;
    case MS_OPCODE_ANNOUNCEMENT_REQUEST:
        return OPCODE_CLASS_ANNOUNCE | OPCODE_CLASS_CONTROL | OPCODE_CLASS_HANDLED;
    case MS_OPCODE_ELECTION:
        return OPCODE_CLASS_ELECTION | OPCODE_CLASS_HANDLED;
    case MS_OPCODE_GET_BACKUP_LIST_REQ:
    case MS_OPCODE_GET_BACKUP_LIST_RESP:
    case MS_OPCODE_BECOME_BACKUP:
        return OPCODE_CLASS_BACKUP | OPCODE_CLASS_HANDLED;
    case MS_OPCODE_MASTER_ANNOUNCEMENT:
    case MS_OPCODE_RESET_BROWSER_STATE:
        return OPCODE_CLASS_CONTROL | OPCODE_CLASS_HANDLED;
    default:
        return OPCODE_CLASS_INVALID;
    }
}

/*
 * Minimum datagram size table matching BowserMinimumDatagramSize (receive.c).
 * Values are offsets from the start of the packet including the 1-byte opcode.
 * Returns 0xFF for opcodes not validated by that table.
 */
WASM_EXPORT uint32_t bowser_min_datagram_size(uint32_t opcode) {
    static const uint8_t min_sizes[MS_OPCODE_MAX] = {
        0xFFu, /* 0 - Illegal */
        10u,   /* 1 - HostAnnouncement (opcode + HOST_ANNOUNCE_PACKET_1.NameComment) */
        0xFFu, /* 2 - AnnouncementRequest */
        0xFFu, /* 3 - InterrogateInfoRequest */
        0xFFu, /* 4 - RelogonRequest */
        0xFFu, /* 5 */
        0xFFu, /* 6 */
        0xFFu, /* 7 */
        14u,   /* 8 - Election (opcode + REQUEST_ELECTION_1.ServerName) */
        2u,    /* 9 - GetBackupListReq (opcode + Token offset) */
        2u,    /* 10 - GetBackupListResp (opcode + Token offset) */
        1u,    /* 11 - BecomeBackupServer */
        32u,   /* 12 - WkGroupAnnouncement (opcode + BROWSE_ANNOUNCE_PACKET_1.Comment) */
        1u,    /* 13 - MasterAnnouncement */
        1u,    /* 14 - ResetBrowserState */
        10u    /* 15 - LocalMasterAnnouncement */
    };
    if (opcode >= MS_OPCODE_MAX) {
        return 0xFFu;
    }
    return (uint32_t)min_sizes[opcode];
}

/*
 * Build BROWSE_ANNOUNCE_PACKET (hostannc.h / announce.c) into g_packet_buf.
 * Name is read from g_name_buf, comment from g_comment_buf.
 * Sets CommentPointer = (0xAA55 << 16) | (browser_ver & 0xFFFF).
 */
WASM_EXPORT uint32_t bowser_build_browse_announce(
    uint32_t opcode,
    uint32_t update_count,
    uint32_t periodicity_ms,
    uint32_t ver_major,
    uint32_t ver_minor,
    uint32_t server_type,
    uint32_t browser_ver
) {
    uint32_t name_len;
    uint32_t comment_len;

    if (opcode != MS_OPCODE_HOST_ANNOUNCEMENT &&
        opcode != MS_OPCODE_WKGROUP_ANNOUNCEMENT &&
        opcode != MS_OPCODE_LOCAL_MASTER_ANNC) {
        return 0;
    }

    zero_bytes(g_packet_buf, 1u + OFF_BROWSE_ANNC_COMMENT + 1u);
    g_packet_buf[0] = (uint8_t)opcode;
    g_packet_buf[1] = (uint8_t)(update_count & 0xFFu);
    write_le32(&g_packet_buf[2], periodicity_ms);

    name_len = safe_strlen(g_name_buf, LM20_CNLEN);
    if (name_len > 0) {
        copy_bytes(&g_packet_buf[6], g_name_buf, name_len);
    }
    g_packet_buf[22] = (uint8_t)(ver_major & 0xFFu);
    g_packet_buf[23] = (uint8_t)(ver_minor & 0xFFu);
    write_le32(&g_packet_buf[24], server_type);
    write_le32(&g_packet_buf[28], (BROWSE_COMMENT_SIG << 16) | (browser_ver & 0xFFFFu));

    comment_len = safe_strlen(g_comment_buf, LM20_MAXCOMMENTSZ);
    if (comment_len > 0) {
        copy_bytes(&g_packet_buf[32], g_comment_buf, comment_len);
    }
    g_packet_buf[32u + comment_len] = 0;

    return 32u + comment_len + 1u;
}

/*
 * Parse BROWSE_ANNOUNCE_PACKET matching BowserHandleServerAnnouncement (NT/WinBALL branch)
 * and BowserHandleDomainAnnouncement in base/fs/rdr2/bowser/announce.c.
 */
WASM_EXPORT uint32_t bowser_parse_browse_announce(uint32_t packet_len, uint32_t is_domain) {
    const uint8_t *payload;
    uint32_t payload_len;
    uint32_t name_len;
    uint32_t comment_len;
    uint32_t comment_ptr;
    uint32_t srv_type;
    uint32_t periodicity_ms;

    if (packet_len < 1u + OFF_BROWSE_ANNC_COMMENT) {
        return BOWSER_ERR_TOO_SMALL;
    }

    g_parsed_opcode = (uint32_t)g_packet_buf[0];
    payload = &g_packet_buf[1];
    payload_len = packet_len - 1u;

    if (is_domain) {
        g_stat_domain_annc += 1u;
    } else {
        g_stat_server_annc += 1u;
    }

    name_len = safe_strlen(&payload[OFF_BROWSE_ANNC_SERVER_NAME],
                           payload_len - OFF_BROWSE_ANNC_SERVER_NAME);
    if (is_domain) {
        if (name_len > NETBIOS_NAME_LEN) {
            return BOWSER_ERR_BAD_NAME;
        }
    } else {
        if (name_len > NETBIOS_NAME_LEN - 1u) {
            return BOWSER_ERR_BAD_NAME;
        }
    }

    comment_len = safe_strlen(&payload[OFF_BROWSE_ANNC_COMMENT],
                              payload_len - OFF_BROWSE_ANNC_COMMENT);
    if (!is_domain && comment_len > LM20_MAXCOMMENTSZ) {
        return BOWSER_ERR_BAD_COMMENT;
    }

    zero_bytes(g_name_buf, (uint32_t)sizeof(g_name_buf));
    if (name_len > LM20_CNLEN && is_domain) {
        name_len = LM20_CNLEN;
    }
    if (name_len > 0) {
        copy_bytes(g_name_buf, &payload[OFF_BROWSE_ANNC_SERVER_NAME], name_len);
    }
    g_name_buf[name_len] = 0;

    zero_bytes(g_comment_buf, (uint32_t)sizeof(g_comment_buf));
    {
        uint32_t max_c = is_domain ? LM20_CNLEN : LM20_MAXCOMMENTSZ;
        if (comment_len > max_c) {
            comment_len = max_c;
        }
        if (comment_len > 0) {
            copy_bytes(g_comment_buf, &payload[OFF_BROWSE_ANNC_COMMENT], comment_len);
        }
        g_comment_buf[comment_len] = 0;
    }

    g_parsed_update_count = (uint32_t)payload[0];
    periodicity_ms = read_le32(&payload[1]);
    g_parsed_periodicity_sec = (periodicity_ms + 999u) / 1000u;
    g_parsed_ver_major = (uint32_t)payload[21];
    g_parsed_ver_minor = (uint32_t)payload[22];
    srv_type = read_le32(&payload[23]);
    comment_ptr = read_le32(&payload[27]);

    if (is_domain) {
        if ((srv_type & SV_TYPE_DOMAIN_ENUM) == 0) {
            srv_type = SV_TYPE_DOMAIN_ENUM;
        }
        g_parsed_browser_ver = 0;
    } else {
        if ((comment_ptr >> 16) == BROWSE_COMMENT_SIG) {
            g_parsed_browser_ver = comment_ptr & 0xFFFFu;
        } else if ((srv_type & SV_TYPE_NT) == 0) {
            g_parsed_browser_ver = BROWSER_VERSION_PACKED;
        } else {
            g_parsed_browser_ver = 0;
        }
    }
    g_parsed_server_type = srv_type;

    return BOWSER_OK;
}

/*
 * Build LanMan HOST_ANNOUNCE_PACKET (hostannc.h / announce.c) into g_packet_buf.
 */
WASM_EXPORT uint32_t bowser_build_host_announce(
    uint32_t server_type,
    uint32_t ver_major,
    uint32_t ver_minor,
    uint32_t periodicity_sec
) {
    uint32_t name_len;
    uint32_t comment_len;
    uint32_t pos;

    g_packet_buf[0] = (uint8_t)MS_OPCODE_HOST_ANNOUNCEMENT;
    g_packet_buf[1] = 0; /* CompatibilityPad */
    write_le32(&g_packet_buf[2], server_type);
    g_packet_buf[6] = (uint8_t)(ver_major & 0xFFu);
    g_packet_buf[7] = (uint8_t)(ver_minor & 0xFFu);
    write_le16(&g_packet_buf[8], periodicity_sec);

    pos = 10u;
    name_len = safe_strlen(g_name_buf, NETBIOS_NAME_LEN);
    if (name_len > 0) {
        copy_bytes(&g_packet_buf[pos], g_name_buf, name_len);
    }
    pos += name_len;
    g_packet_buf[pos++] = 0;

    comment_len = safe_strlen(g_comment_buf, LM20_MAXCOMMENTSZ);
    if (comment_len > 0) {
        copy_bytes(&g_packet_buf[pos], g_comment_buf, comment_len);
    }
    pos += comment_len;
    g_packet_buf[pos++] = 0;

    return pos;
}

/*
 * Parse LanMan HOST_ANNOUNCE_PACKET matching the else branch of
 * BowserHandleServerAnnouncement (base/fs/rdr2/bowser/announce.c).
 */
WASM_EXPORT uint32_t bowser_parse_host_announce(uint32_t packet_len) {
    const uint8_t *payload;
    uint32_t name_comment_max;
    uint32_t name_len;
    uint32_t comment_len = 0;

    if (packet_len < 1u + OFF_HOST_ANNC_NAME_COMMENT) {
        return BOWSER_ERR_TOO_SMALL;
    }

    g_stat_server_annc += 1u;
    g_parsed_opcode = (uint32_t)g_packet_buf[0];
    payload = &g_packet_buf[1];
    name_comment_max = (packet_len - 1u) - OFF_HOST_ANNC_NAME_COMMENT;

    name_len = safe_strlen(&payload[OFF_HOST_ANNC_NAME_COMMENT], name_comment_max);
    if (name_len > NETBIOS_NAME_LEN) {
        return BOWSER_ERR_BAD_NAME;
    }

    if (name_len < name_comment_max) {
        comment_len = safe_strlen(&payload[OFF_HOST_ANNC_NAME_COMMENT + name_len + 1u],
                                  name_comment_max - name_len - 1u);
        if (comment_len > LM20_MAXCOMMENTSZ) {
            return BOWSER_ERR_BAD_COMMENT;
        }
    }

    zero_bytes(g_name_buf, (uint32_t)sizeof(g_name_buf));
    if (name_len > 0) {
        copy_bytes(g_name_buf, &payload[OFF_HOST_ANNC_NAME_COMMENT], name_len);
    }
    g_name_buf[name_len] = 0;

    zero_bytes(g_comment_buf, (uint32_t)sizeof(g_comment_buf));
    if (comment_len > 0) {
        copy_bytes(g_comment_buf, &payload[OFF_HOST_ANNC_NAME_COMMENT + name_len + 1u], comment_len);
    }
    g_comment_buf[comment_len] = 0;

    g_parsed_server_type = read_le32(&payload[1]);
    g_parsed_ver_major = (uint32_t)payload[5];
    g_parsed_ver_minor = (uint32_t)payload[6];
    g_parsed_periodicity_sec = read_le16(&payload[7]);
    g_parsed_browser_ver = BROWSER_VERSION_PACKED;

    return BOWSER_OK;
}

/*
 * Insert or update the currently parsed announcement in g_table.
 * Matches BowserCompareAnnouncement (name comparison) and ANNOUNCE_ENTRY expiration.
 */
WASM_EXPORT uint32_t bowser_table_upsert_parsed(uint32_t now_sec) {
    uint32_t i;
    int32_t free_idx = -1;
    uint32_t clen;
    uint32_t period;

    for (i = 0; i < ANNOUNCE_MAX_ENTS; i++) {
        if (g_table[i].used) {
            if (str_cmp_ascii(g_table[i].server_name, g_name_buf, NETBIOS_NAME_LEN) == 0) {
                free_idx = (int32_t)i;
                break;
            }
        } else if (free_idx < 0) {
            free_idx = (int32_t)i;
        }
    }

    if (free_idx < 0) {
        return BOWSER_ERR_TABLE_FULL;
    }

    if (!g_table[free_idx].used) {
        g_table[free_idx].used = 1u;
        g_table[free_idx].signature = (uint16_t)STRUCTURE_SIGNATURE_ANNOUNCE_ENTRY;
        g_table[free_idx].serial_id = g_next_serial++;
        g_table_count += 1u;
    }

    period = g_parsed_periodicity_sec;
    g_table[free_idx].expiration_sec = now_sec + period * HOST_ANNOUNCEMENT_AGE;
    g_table[free_idx].browser_version = (uint16_t)g_parsed_browser_ver;
    g_table[free_idx].server_type = g_parsed_server_type;
    g_table[free_idx].periodicity_sec = (uint16_t)period;
    g_table[free_idx].ver_major = (uint8_t)g_parsed_ver_major;
    g_table[free_idx].ver_minor = (uint8_t)g_parsed_ver_minor;
    g_table[free_idx].flags = (g_parsed_browser_ver < BROWSER_VERSION_PACKED &&
                               (g_parsed_server_type & SV_TYPE_BACKUP_BROWSER))
                                  ? ANNOUNCE_OLD_BACKUP
                                  : 0u;

    zero_bytes(g_table[free_idx].server_name, (uint32_t)sizeof(g_table[free_idx].server_name));
    copy_bytes(g_table[free_idx].server_name, g_name_buf, NETBIOS_NAME_LEN);

    zero_bytes(g_table[free_idx].server_comment, (uint32_t)sizeof(g_table[free_idx].server_comment));
    clen = safe_strlen(g_comment_buf, 63u);
    if (clen > 0) {
        copy_bytes(g_table[free_idx].server_comment, g_comment_buf, clen);
    }

    return BOWSER_OK;
}

/*
 * BowserAgeServerAnnouncements (base/fs/rdr2/bowser/announce.c)
 * Removes expired entries where now_sec >= expiration_sec; returns count removed.
 */
WASM_EXPORT uint32_t bowser_table_age(uint32_t now_sec) {
    uint32_t i;
    uint32_t removed = 0;

    for (i = 0; i < ANNOUNCE_MAX_ENTS; i++) {
        if (g_table[i].used && now_sec >= g_table[i].expiration_sec) {
            zero_bytes((uint8_t *)&g_table[i], (uint32_t)sizeof(g_table[i]));
            if (g_table_count > 0) {
                g_table_count -= 1u;
            }
            removed += 1u;
        }
    }
    return removed;
}

/*
 * Required backup browser count from SERVERS_PER_BACKUP (32) and MIN_CONFIGURED_BROWSERS (1).
 */
WASM_EXPORT uint32_t bowser_required_backups(uint32_t server_count) {
    uint32_t n = server_count / SERVERS_PER_BACKUP;
    if (n < MIN_CONFIGURED_BROWSERS) {
        n = MIN_CONFIGURED_BROWSERS;
    }
    return n;
}

/* Exported buffer pointers and state accessors */
WASM_EXPORT uint32_t bowser_packet_buf(void) { return (uint32_t)g_packet_buf; }
WASM_EXPORT uint32_t bowser_name_buf(void) { return (uint32_t)g_name_buf; }
WASM_EXPORT uint32_t bowser_comment_buf(void) { return (uint32_t)g_comment_buf; }

WASM_EXPORT uint32_t bowser_get_role(void) { return g_role; }
WASM_EXPORT uint32_t bowser_get_election_state(void) { return g_election_state; }
WASM_EXPORT uint32_t bowser_get_criteria(void) { return g_election_criteria; }
WASM_EXPORT uint32_t bowser_get_last_delay(void) { return g_last_delay_ms; }
WASM_EXPORT uint32_t bowser_get_election_count(void) { return g_election_count; }
WASM_EXPORT uint32_t bowser_get_elections_sent(void) { return g_elections_sent; }
WASM_EXPORT uint32_t bowser_get_next_election(void) { return g_next_election_ms; }
WASM_EXPORT uint32_t bowser_get_flags(void) { return g_elect_flags; }
WASM_EXPORT uint32_t bowser_get_table_count(void) { return g_table_count; }

WASM_EXPORT uint32_t bowser_get_parsed_opcode(void) { return g_parsed_opcode; }
WASM_EXPORT uint32_t bowser_get_parsed_version(void) { return g_parsed_version; }
WASM_EXPORT uint32_t bowser_get_parsed_criteria(void) { return g_parsed_criteria; }
WASM_EXPORT uint32_t bowser_get_parsed_uptime(void) { return g_parsed_uptime; }
WASM_EXPORT uint32_t bowser_get_parsed_server_type(void) { return g_parsed_server_type; }
WASM_EXPORT uint32_t bowser_get_parsed_browser_ver(void) { return g_parsed_browser_ver; }
WASM_EXPORT uint32_t bowser_get_parsed_periodicity(void) { return g_parsed_periodicity_sec; }

WASM_EXPORT uint32_t bowser_get_stat_elections(void) { return g_stat_elections; }
WASM_EXPORT uint32_t bowser_get_stat_server_annc(void) { return g_stat_server_annc; }
WASM_EXPORT uint32_t bowser_get_stat_domain_annc(void) { return g_stat_domain_annc; }
WASM_EXPORT uint32_t bowser_get_stat_elections_won(void) { return g_stat_elections_won; }
WASM_EXPORT uint32_t bowser_get_stat_elections_lost(void) { return g_stat_elections_lost; }
WASM_EXPORT uint32_t bowser_get_version_const(void) { return BROWSER_VERSION_PACKED; }
