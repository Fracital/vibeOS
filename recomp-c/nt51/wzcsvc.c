/*
 * Standalone freestanding C -> WASM port of the NT 5.1 Wireless Zero
 * Configuration (wzcsvc) subsystem.
 *
 * Derived from Microsoft NT 5.1 XPSP1 sources under:
 *   net/layer2svc/zeroconf/server/state.h
 *   net/layer2svc/zeroconf/server/state.c
 *   net/layer2svc/zeroconf/server/intflist.h
 *   net/layer2svc/zeroconf/server/intflist.c
 *   net/layer2svc/zeroconf/server/utils.h
 *   net/layer2svc/zeroconf/server/utils.c
 *   net/inc/wzcsapi.h
 *   public/sdk/inc/ntddndis.h
 *
 * Freestanding WASM ABI rules:
 *   - uint8_t / uint32_t exported parameters only (no signext i8)
 *   - static storage only (fits well inside 64 KiB wasm stack)
 *   - explicit byte loops (no memcpy/memset imports)
 *   - 32-bit arithmetic only (no __multi3)
 */

#include <stdint.h>

#ifdef __wasm__
#define WZC_EXPORT __attribute__((used, visibility("default")))
#else
#define WZC_EXPORT
#endif

/* --- Win32 error codes used in state.c / intflist.c / utils.c --- */
#define ERROR_SUCCESS                   0u
#define ERROR_INVALID_PARAMETER         87u
#define ERROR_NOT_ENOUGH_MEMORY         8u
#define ERROR_NOT_FOUND                 1168u
#define ERROR_CONTINUE                  1246u
#define ERROR_MEDIA_INCOMPATIBLE        1105u
#define ERROR_INVALID_HANDLE            6u
#define ERROR_NO_MORE_ITEMS             259u

/* --- Timer intervals (net/layer2svc/zeroconf/server/state.h) --- */
#define TMMS_INFINITE                   0x7FFFFFFFu
#define TMMS_Tr                         0x00000BB8u /* 3000 ms: rescan timeout */
#define TMMS_Tc                         0x0000EA60u /* 60000 ms: retry valid config */
#define TMMS_Tp                         0x000007D0u /* 2000 ms: expect media connect */
#define TMMS_Tf                         0x0000EA60u /* 60000 ms: recover from failed config */
#define TMMS_Td                         0x00001388u /* 5000 ms: delay {SSr} processing */

/* --- Public WZC config flags (net/inc/wzcsapi.h) --- */
#define WZCCTL_MAX_WEPK_MATERIAL        32u
#define WZCCTL_WEPK_PRESENT             0x00000001u
#define WZCCTL_WEPK_XFORMAT             0x00000002u
#define WZCCTL_VOLATILE                 0x00000004u
#define WZCCTL_POLICY                   0x00000008u

/* --- Internal WZC config flags (net/layer2svc/zeroconf/server/intflist.h) --- */
#define WZCCTL_INTERNAL_MASK            0xFFFF0000u
#define WZCCTL_INTERNAL_DELETED         0x00010000u
#define WZCCTL_INTERNAL_FORCE_CONNECT   0x00020000u
#define WZCCTL_INTERNAL_BLOCKED         0x00040000u
#define WZCCTL_INTERNAL_SHADOW          0x00080000u

/* --- Public interface control flags (net/inc/wzcsapi.h) --- */
#define INTFCTL_CM_MASK                 0x00000007u
#define INTFCTL_ENABLED                 0x00008000u
#define INTFCTL_FALLBACK                0x00004000u
#define INTFCTL_OIDSSUPP                0x00002000u
#define INTFCTL_VOLATILE                0x00001000u
#define INTFCTL_POLICY                  0x00000800u
#define INTFCTL_PUBLIC_MASK             0x0000FFFFu

/* --- Internal interface control flags (net/layer2svc/zeroconf/server/intflist.h) --- */
#define INTFCTL_INTERNAL_MASK           0xFFFF0000u
#define INTFCTL_INTERNAL_TM_ON          0x00010000u
#define INTFCTL_INTERNAL_FAKE_WKEY      0x00020000u
#define INTFCTL_INTERNAL_FORCE_CFGREM   0x00040000u
#define INTFCTL_INTERNAL_NO_DELAY       0x00080000u
#define INTFCTL_INTERNAL_SIGNAL         0x00100000u
#define INTFCTL_INTERNAL_BLK_MEDIACONN  0x00200000u
#define INTFCTL_INTERNAL_ONE_TIME       0x00400000u
#define INTFCTL_INTERNAL_INITFAILNOTIF  0x00800000u

/* --- INTF_LIST_SCAN flag (net/inc/wzcsapi.h) --- */
#define INTF_LIST_SCAN                  0x00000080u

/* --- Reserved byte attribute encoding (net/inc/wzcsapi.h) --- */
#define NWB_AUTHMODE_MASK               0x03u
#define NWB_SELCATEG_MASK               0x1Cu

#define NWB_SET_AUTHMODE(cfg, am) \
    ((cfg)->reserved[1] = (uint8_t)(((cfg)->reserved[1] & (uint8_t)~NWB_AUTHMODE_MASK) | ((am) & NWB_AUTHMODE_MASK)))
#define NWB_GET_AUTHMODE(cfg) \
    ((uint32_t)((cfg)->reserved[1] & NWB_AUTHMODE_MASK))

#define NWB_SET_SELCATEG(cfg, sc) \
    ((cfg)->reserved[1] = (uint8_t)(((cfg)->reserved[1] & (uint8_t)~NWB_SELCATEG_MASK) | (((sc) << 2u) & NWB_SELCATEG_MASK)))
#define NWB_GET_SELCATEG(cfg) \
    ((uint32_t)(((cfg)->reserved[1] & NWB_SELCATEG_MASK) >> 2u))

/* --- Blocked list TTL (net/layer2svc/zeroconf/server/intflist.h) --- */
#define WZC_INTERNAL_BLOCKED_TTL        3u

/* --- NDIS 802.11 constants (public/sdk/inc/ntddndis.h) --- */
#define NDIS_802_11_MAX_SSID_LEN        32u
#define NDIS_802_11_MAC_LEN             6u

#define Ndis802_11IBSS                  0u
#define Ndis802_11Infrastructure        1u
#define Ndis802_11AutoUnknown           2u
#define Ndis802_11InfrastructureMax     3u

#define Ndis802_11AuthModeOpen          0u
#define Ndis802_11AuthModeShared        1u
#define Ndis802_11AuthModeAutoSwitch    2u
#define Ndis802_11AuthModeMax           3u

#define Ndis802_11WEPEnabled            0u
#define Ndis802_11WEPDisabled           1u
#define Ndis802_11WEPKeyAbsent          2u
#define Ndis802_11WEPNotSupported       3u

#define NdisPhysicalMediumWirelessLan   9u

/* --- Media state --- */
#define MEDIA_STATE_CONNECTED           0u
#define MEDIA_STATE_DISCONNECTED        1u

/* --- NETCON_STATUS subset used by state.c --- */
#define NCS_DISCONNECTED                0u
#define NCS_CONNECTING                  1u
#define NCS_CONNECTED                   2u
#define NCS_DISCONNECTING               3u
#define NCS_MEDIA_DISCONNECTED          7u

/* --- ENUM_SELCATEG (net/layer2svc/zeroconf/server/intflist.h) --- */
#define eVPI                            0u /* visible, preferred infrastructure */
#define eVI                             1u /* visible, non-preferred infrastructure */
#define ePI                             2u /* non-visible, preferred infrastructure */
#define eVPA                            3u /* visible, preferred adhoc */
#define eVA                             4u /* visible, non-preferred adhoc */
#define ePA                             5u /* non-visible, preferred adhoc */
#define eN                              6u /* invalid / neutral */
#define WZC_NUM_SELCATEG                7u

/* --- State handler IDs corresponding to state.h --- */
#define WZC_STATE_INIT                  0u /* {SI}   StateInitFn */
#define WZC_STATE_HARD_RESET            1u /* {SHr}  StateHardResetFn */
#define WZC_STATE_SOFT_RESET            2u /* {SSr}  StateSoftResetFn */
#define WZC_STATE_DELAY_SOFT_RESET      3u /* {SDSr} StateDelaySoftResetFn */
#define WZC_STATE_QUERY                 4u /* {SQ}   StateQueryFn */
#define WZC_STATE_ITERATE               5u /* {SIter} StateIterateFn */
#define WZC_STATE_NOTIFY                6u /* {SN}   StateNotifyFn */
#define WZC_STATE_CFG_HARD_KEY          7u /* {SCk}  StateCfgHardKeyFn */
#define WZC_STATE_CONFIGURED            8u /* {SC}   StateConfiguredFn */
#define WZC_STATE_CFG_REMOVE            9u /* {SRs}  StateCfgRemoveFn */
#define WZC_STATE_CFG_PRESERVE          10u /* {SPs} StateCfgPreserveFn */
#define WZC_STATE_FAILED                11u /* {SF}  StateFailedFn */

/* --- ESTATE_EVENT (net/layer2svc/zeroconf/server/state.h) --- */
#define eEventAdd                       0u
#define eEventRemove                    1u
#define eEventConnect                   2u
#define eEventDisconnect                3u
#define eEventTimeout                   4u
#define eEventCmdRefresh                5u
#define eEventCmdReset                  6u
#define eEventCmdCfgNext                7u
#define eEventCmdCfgDelete              8u
#define eEventCmdCfgNoop                9u

/* --- List selectors for exported helpers --- */
#define WZC_LIST_VISIBLE                0u
#define WZC_LIST_PREFERRED              1u
#define WZC_LIST_SELECTED               2u
#define WZC_LIST_BLOCKED                3u

/* --- Stats indices for wzc_intf_get_stat --- */
#define WZC_STAT_TRANSITIONS            0u
#define WZC_STAT_SCANS                  1u
#define WZC_STAT_QUERIES                2u
#define WZC_STAT_CONNECTS               3u
#define WZC_STAT_DISCONNECTS            4u
#define WZC_STAT_TIMEOUTS               5u
#define WZC_STAT_FAILURES               6u
#define WZC_STAT_CONFIG_REMOVES         7u
#define WZC_STAT_CONFIG_PRESERVES       8u
#define WZC_STAT_BLOCKED_UPDATES        9u
#define WZC_STAT_BLOCKED_EXPIRED        10u
#define WZC_STAT_DHCP_RELEASES          11u
#define WZC_STAT_DHCP_REFRESHES         12u
#define WZC_STAT_NOTIFS_SENT            13u
#define WZC_STAT_BALLOONS_SENT          14u
#define WZC_STAT_MAX                    15u

/* --- Match result codes for wzc_match_config --- */
#define WZC_MATCH_MISMATCH              0u
#define WZC_MATCH_EXACT                 1u
#define WZC_MATCH_WEP_DIFF_ONLY         2u

/* --- Capacity limits (static storage) --- */
#define WZC_MAX_INTFS                   4u
#define WZC_MAX_VISIBLE                 16u
#define WZC_MAX_PREFERRED               16u
#define WZC_MAX_SELECTED                32u
#define WZC_MAX_BLOCKED                 16u
#define WZC_MAX_TRANSITIONS_PER_EVENT   64u
#define WZC_STAGE_BUF_SIZE              128u

/* --- Structures matching net/inc/wzcsapi.h and server/intflist.h --- */
typedef struct {
    uint32_t ssid_len;
    uint8_t  ssid[NDIS_802_11_MAX_SSID_LEN];
} wzc_ssid_t;

typedef struct {
    uint32_t ctl_flags;
    uint8_t  mac[NDIS_802_11_MAC_LEN];
    uint8_t  reserved[2]; /* [0] = blocked TTL / retry counter, [1] = ---SSSAA */
    wzc_ssid_t ssid;
    uint32_t privacy;
    int32_t  rssi;
    uint32_t infra_mode;
    uint32_t auth_mode;
    uint32_t key_index;
    uint32_t key_length;
    uint8_t  key_material[WZCCTL_MAX_WEPK_MATERIAL];
} wzc_wlan_config_t;

typedef struct {
    uint32_t used;
    uint32_t ctl_flags;
    uint32_t state;
    uint32_t nc_status;
    uint32_t media_state;
    uint32_t physical_media_type;
    uint32_t session_handle;
    uint32_t timer_ms;
    uint32_t last_error;
    uint32_t oid_scan_ok;
    uint32_t oid_query_ok;
    uint32_t oid_set_ok;
    uint32_t last_balloon_visible_count;
    uint8_t  local_mac[NDIS_802_11_MAC_LEN];
    uint8_t  pad[2];
    wzc_wlan_config_t current;

    uint32_t v_count;
    wzc_wlan_config_t v_list[WZC_MAX_VISIBLE];

    uint32_t p_count;
    uint32_t p_index;
    wzc_wlan_config_t p_list[WZC_MAX_PREFERRED];

    uint32_t s_count;
    uint32_t s_index;
    wzc_wlan_config_t s_list[WZC_MAX_SELECTED];

    uint32_t b_count;
    wzc_wlan_config_t b_list[WZC_MAX_BLOCKED];

    uint32_t stats[WZC_STAT_MAX];
} wzc_intf_context_t;

/*
 * Fake WEP key from net/layer2svc/zeroconf/server/intflist.c (104-bit key).
 * Used when privacy is required without a configured key, and for XOR
 * scrambling in LstGenInitialSessionKeys.
 */
static const uint8_t g_fake_key_material[13] = {
    0x56u, 0x09u, 0x08u, 0x98u, 0x4Du, 0x08u, 0x11u,
    0x66u, 0x42u, 0x03u, 0x01u, 0x67u, 0x66u
};

/* Static state */
static wzc_intf_context_t g_intfs[WZC_MAX_INTFS];
static uint8_t g_stage_buf[WZC_STAGE_BUF_SIZE];
static wzc_wlan_config_t g_scratch_slist[WZC_MAX_SELECTED];
static wzc_wlan_config_t g_scratch_blist[WZC_MAX_BLOCKED];
static uint32_t g_scratch_s_count = 0u;
static uint32_t g_scratch_s_index = 0u;

/* --- Freestanding byte helpers (avoid memcpy/memset imports) --- */
static void wzc_zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = 0u;
    }
}

static void wzc_copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint32_t wzc_eq_bytes(const uint8_t *a, const uint8_t *b, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (a[i] != b[i]) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t wzc_is_null_buffer(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (buf[i] != 0u) {
            return 0u;
        }
    }
    return 1u;
}

static void wzc_copy_config(wzc_wlan_config_t *dst, const wzc_wlan_config_t *src) {
    wzc_copy_bytes((uint8_t *)dst, (const uint8_t *)src, (uint32_t)sizeof(wzc_wlan_config_t));
}

static void wzc_zero_config(wzc_wlan_config_t *dst) {
    wzc_zero_bytes((uint8_t *)dst, (uint32_t)sizeof(wzc_wlan_config_t));
}

static void wzc_set_timer(wzc_intf_context_t *ctx, uint32_t ms) {
    ctx->timer_ms = ms;
    if (ms == TMMS_INFINITE) {
        ctx->ctl_flags &= ~INTFCTL_INTERNAL_TM_ON;
    } else {
        ctx->ctl_flags |= INTFCTL_INTERNAL_TM_ON;
    }
}

/* --- WzcFindConfig (net/layer2svc/zeroconf/server/utils.c) --- */
static int32_t wzc_find_config_in(
    const wzc_wlan_config_t *list,
    uint32_t count,
    const wzc_wlan_config_t *target,
    uint32_t start_idx)
{
    uint32_t i;
    for (i = start_idx; i < count; i++) {
        const wzc_wlan_config_t *crt = &list[i];
        if (crt->infra_mode == target->infra_mode &&
            crt->ssid.ssid_len == target->ssid.ssid_len &&
            wzc_eq_bytes(crt->ssid.ssid, target->ssid.ssid, crt->ssid.ssid_len)) {
            return (int32_t)i;
        }
    }
    return -1;
}

/* --- WzcMatchConfig (net/layer2svc/zeroconf/server/utils.c) --- */
static uint32_t wzc_match_config_internal(
    const wzc_wlan_config_t *a,
    const wzc_wlan_config_t *b,
    uint32_t *wep_diff_only)
{
    uint32_t diff = 0u;
    uint32_t wep_diff = 0u;

    if ((a->ctl_flags & WZCCTL_WEPK_PRESENT) != (b->ctl_flags & WZCCTL_WEPK_PRESENT)) {
        diff = 1u;
    }
    if (a->privacy != b->privacy) {
        diff = 1u;
    }
    if (a->infra_mode != b->infra_mode) {
        diff = 1u;
    }
    if (a->auth_mode != b->auth_mode) {
        diff = 1u;
    }
    if (a->ssid.ssid_len != b->ssid.ssid_len ||
        !wzc_eq_bytes(a->ssid.ssid, b->ssid.ssid, NDIS_802_11_MAX_SSID_LEN)) {
        diff = 1u;
    }

    if (a->key_index != b->key_index) {
        wep_diff = 1u;
    }
    if (a->key_length != b->key_length) {
        wep_diff = 1u;
    }
    if (!wzc_eq_bytes(a->key_material, b->key_material, WZCCTL_MAX_WEPK_MATERIAL)) {
        wep_diff = 1u;
    }

    if (wep_diff_only != (uint32_t *)0) {
        *wep_diff_only = (!diff && wep_diff) ? 1u : 0u;
    }

    return (!diff && !wep_diff) ? 1u : 0u;
}

/* --- LstUpdateBlockedList (net/layer2svc/zeroconf/server/intflist.c) --- */
static void wzc_update_blocked_list_internal(wzc_intf_context_t *ctx) {
    uint32_t i;
    uint32_t out_count = 0u;
    uint32_t changed = 0u;

    for (i = 0u; i < ctx->b_count; i++) {
        if (ctx->b_list[i].reserved[0] > 0u) {
            if (out_count < WZC_MAX_BLOCKED) {
                wzc_copy_config(&g_scratch_blist[out_count], &ctx->b_list[i]);
                out_count++;
            }
        } else {
            changed = 1u;
        }
    }

    for (i = 0u; i < ctx->s_count; i++) {
        if (ctx->s_list[i].ctl_flags & WZCCTL_INTERNAL_BLOCKED) {
            if (wzc_find_config_in(g_scratch_blist, out_count, &ctx->s_list[i], 0u) < 0 &&
                out_count < WZC_MAX_BLOCKED) {
                wzc_copy_config(&g_scratch_blist[out_count], &ctx->s_list[i]);
                g_scratch_blist[out_count].reserved[0] = (uint8_t)WZC_INTERNAL_BLOCKED_TTL;
                out_count++;
                changed = 1u;
            }
        }
    }

    ctx->b_count = out_count;
    for (i = 0u; i < out_count; i++) {
        wzc_copy_config(&ctx->b_list[i], &g_scratch_blist[i]);
    }

    if (changed) {
        ctx->stats[WZC_STAT_BLOCKED_UPDATES]++;
    }
}

/* --- LstDeprecateBlockedList (net/layer2svc/zeroconf/server/intflist.c) --- */
static void wzc_deprecate_blocked_list_internal(wzc_intf_context_t *ctx) {
    uint32_t i = 0u;
    uint32_t changed = 0u;

    while (i < ctx->b_count) {
        wzc_wlan_config_t *cfg = &ctx->b_list[i];
        if (wzc_find_config_in(ctx->v_list, ctx->v_count, cfg, 0u) >= 0) {
            cfg->reserved[0] = (uint8_t)WZC_INTERNAL_BLOCKED_TTL;
            i++;
        } else {
            if (cfg->reserved[0] > 0u) {
                cfg->reserved[0]--;
            }
            if (cfg->reserved[0] == 0u) {
                uint32_t last = ctx->b_count - 1u;
                if (i != last) {
                    wzc_copy_config(cfg, &ctx->b_list[last]);
                }
                ctx->b_count--;
                ctx->stats[WZC_STAT_BLOCKED_EXPIRED]++;
                changed = 1u;
            } else {
                i++;
            }
        }
    }

    if (changed) {
        ctx->stats[WZC_STAT_BLOCKED_UPDATES]++;
    }
}

/* --- LstBuildSelectList (net/layer2svc/zeroconf/server/intflist.c) --- */
static uint32_t wzc_build_select_list_internal(wzc_intf_context_t *ctx) {
    uint32_t cnt[WZC_NUM_SELCATEG];
    uint32_t i;
    uint32_t total = 0u;
    int32_t crt_pref_idx = -1;
    uint32_t cm = ctx->ctl_flags & INTFCTL_CM_MASK;

    for (i = 0u; i < WZC_NUM_SELCATEG; i++) {
        cnt[i] = 0u;
    }

    /* Classify visible list entries */
    for (i = 0u; i < ctx->v_count; i++) {
        wzc_wlan_config_t *vcfg = &ctx->v_list[i];
        int32_t vdup = wzc_find_config_in(ctx->v_list, ctx->v_count, vcfg, i + 1u);
        uint32_t ctg;

        if (vdup >= 0 ||
            !(ctx->ctl_flags & INTFCTL_FALLBACK) ||
            (cm != Ndis802_11AutoUnknown && cm != vcfg->infra_mode) ||
            wzc_find_config_in(ctx->b_list, ctx->b_count, vcfg, 0u) >= 0) {
            ctg = eN;
        } else if (vcfg->infra_mode == Ndis802_11Infrastructure) {
            ctg = eVI;
        } else if (vcfg->infra_mode == Ndis802_11IBSS) {
            ctg = eVA;
        } else {
            ctg = eN;
        }

        NWB_SET_SELCATEG(vcfg, ctg);
        cnt[ctg]++;
    }

    /* Promote current successful config if still in preferred list */
    if (ctx->s_count > 0u && ctx->s_index < ctx->s_count) {
        wzc_wlan_config_t *ccfg = &ctx->s_list[ctx->s_index];
        if (!(ccfg->ctl_flags & WZCCTL_INTERNAL_DELETED)) {
            crt_pref_idx = wzc_find_config_in(ctx->p_list, ctx->p_count, ccfg, 0u);
        }
    }

    /* Classify preferred list entries */
    for (i = 0u; i < ctx->p_count; i++) {
        wzc_wlan_config_t *pcfg = &ctx->p_list[i];
        uint32_t ctg;

        if ((cm != Ndis802_11AutoUnknown && cm != pcfg->infra_mode) ||
            wzc_find_config_in(ctx->b_list, ctx->b_count, pcfg, 0u) >= 0) {
            ctg = eN;
        } else {
            int32_t v_idx = wzc_find_config_in(ctx->v_list, ctx->v_count, pcfg, 0u);
            if ((int32_t)i == crt_pref_idx || v_idx >= 0) {
                if (pcfg->infra_mode == Ndis802_11Infrastructure) {
                    ctg = eVPI;
                } else if (pcfg->infra_mode == Ndis802_11IBSS) {
                    ctg = eVPA;
                } else {
                    ctg = eN;
                }

                if (v_idx >= 0) {
                    wzc_wlan_config_t *vcfg = &ctx->v_list[v_idx];
                    uint32_t old_vctg = NWB_GET_SELCATEG(vcfg);
                    if (cnt[old_vctg] > 0u) {
                        cnt[old_vctg]--;
                    }
                    NWB_SET_SELCATEG(vcfg, eN);
                    cnt[eN]++;
                }
            } else {
                if (pcfg->infra_mode == Ndis802_11Infrastructure) {
                    ctg = ePI;
                } else if (pcfg->infra_mode == Ndis802_11IBSS) {
                    ctg = ePA;
                } else {
                    ctg = eN;
                }
            }
        }

        NWB_SET_SELCATEG(pcfg, ctg);
        cnt[ctg]++;
    }

    /* Total selected items across categories eVPI..ePA */
    for (i = eVPI; i < eN; i++) {
        total += cnt[i];
    }
    if (total > WZC_MAX_SELECTED) {
        total = WZC_MAX_SELECTED;
    }

    g_scratch_s_count = total;
    g_scratch_s_index = total;

    if (total > 0u) {
        uint32_t cursor = total;
        int32_t c;
        for (c = (int32_t)(eN - 1u); c >= (int32_t)eVPI; c--) {
            if (cnt[c] > cursor) {
                cnt[c] = 0u;
            } else {
                cursor -= cnt[c];
                cnt[c] = cursor;
            }
        }
    }

    /* Copy preferred entries into scratch selection list */
    for (i = 0u; i < ctx->p_count; i++) {
        wzc_wlan_config_t *pcfg = &ctx->p_list[i];
        uint32_t ctg = NWB_GET_SELCATEG(pcfg);
        if (total > 0u && ctg != eN && cnt[ctg] < WZC_MAX_SELECTED) {
            wzc_wlan_config_t *scfg = &g_scratch_slist[cnt[ctg]];
            wzc_copy_config(scfg, pcfg);
            scfg->ctl_flags &= ~WZCCTL_INTERNAL_DELETED;
            if (i == ctx->p_index) {
                g_scratch_s_index = cnt[ctg];
            }
            cnt[ctg]++;
        }
        NWB_SET_SELCATEG(pcfg, 0u);
    }

    /* Copy remaining visible entries into scratch selection list */
    for (i = 0u; i < ctx->v_count; i++) {
        wzc_wlan_config_t *vcfg = &ctx->v_list[i];
        uint32_t ctg = NWB_GET_SELCATEG(vcfg);
        if (total > 0u && ctg != eN && cnt[ctg] < WZC_MAX_SELECTED) {
            wzc_wlan_config_t *scfg = &g_scratch_slist[cnt[ctg]];
            wzc_copy_config(scfg, vcfg);
            scfg->ctl_flags &= ~WZCCTL_INTERNAL_DELETED;
            cnt[ctg]++;
        }
        NWB_SET_SELCATEG(vcfg, 0u);
    }

    return total;
}

/* --- LstChangedSelectList (net/layer2svc/zeroconf/server/intflist.c) --- */
static uint32_t wzc_changed_select_list_internal(
    const wzc_intf_context_t *ctx,
    const wzc_wlan_config_t *ns_list,
    uint32_t ns_count,
    uint32_t ns_index,
    uint32_t *out_sel_idx)
{
    uint32_t changed = 0u;
    *out_sel_idx = 0u;

    if (ctx->s_count == 0u || ns_count == 0u) {
        if (ns_index < ns_count) {
            *out_sel_idx = ns_index;
        }
        return 1u;
    }

    if (ns_index < ns_count) {
        *out_sel_idx = ns_index;
        return 1u;
    }

    {
        const wzc_wlan_config_t *scfg = &ctx->s_list[ctx->s_index];
        int32_t ns_idx = wzc_find_config_in(ns_list, ns_count, scfg, 0u);
        uint32_t i;

        if (ns_idx < 0) {
            uint32_t s_ctg = NWB_GET_SELCATEG(scfg);
            if (s_ctg != eVI && s_ctg != eVA) {
                *out_sel_idx = 0u;
                return 1u;
            }

            for (i = 0u; !changed && i < ns_count; i++) {
                const wzc_wlan_config_t *ncfg = &ns_list[i];
                int32_t old_idx = wzc_find_config_in(ctx->s_list, ctx->s_count, ncfg, 0u);
                if (old_idx < 0 || ctx->s_index < (uint32_t)old_idx) {
                    if (NWB_GET_SELCATEG(ncfg) < s_ctg) {
                        changed = 1u;
                        *out_sel_idx = i;
                    }
                } else if (!wzc_match_config_internal(ncfg, &ctx->s_list[old_idx], (uint32_t *)0)) {
                    changed = 1u;
                    *out_sel_idx = i;
                }
            }
        } else {
            uint32_t ns_ctg = NWB_GET_SELCATEG(&ns_list[ns_idx]);
            for (i = 0u; !changed && i < ns_count; i++) {
                const wzc_wlan_config_t *ncfg = &ns_list[i];
                if ((int32_t)i == ns_idx) {
                    changed = !wzc_match_config_internal(ncfg, scfg, (uint32_t *)0);
                    break;
                }
                {
                    uint32_t n_ctg = NWB_GET_SELCATEG(ncfg);
                    int32_t old_idx = wzc_find_config_in(ctx->s_list, ctx->s_count, ncfg, 0u);
                    if (old_idx < 0 || ctx->s_index < (uint32_t)old_idx) {
                        if (n_ctg != ns_ctg || (n_ctg != eVI && n_ctg != eVA)) {
                            changed = 1u;
                            *out_sel_idx = i;
                        }
                    } else {
                        uint32_t old_ctg = NWB_GET_SELCATEG(&ctx->s_list[old_idx]);
                        if (n_ctg != old_ctg && (old_ctg == ePI || old_ctg == ePA)) {
                            changed = 1u;
                            *out_sel_idx = i;
                        } else if (!wzc_match_config_internal(ncfg, &ctx->s_list[old_idx], (uint32_t *)0)) {
                            changed = 1u;
                            *out_sel_idx = i;
                        }
                    }
                }
            }
        }
    }

    return changed;
}

/* --- State handler functions (net/layer2svc/zeroconf/server/state.c) --- */
static uint32_t wzc_state_init(wzc_intf_context_t *ctx) {
    if (ctx->physical_media_type != NdisPhysicalMediumWirelessLan) {
        return ERROR_MEDIA_INCOMPATIBLE;
    }

    if (ctx->oid_query_ok) {
        ctx->ctl_flags |= INTFCTL_OIDSSUPP;
    }

    ctx->ctl_flags |= INTFCTL_INTERNAL_SIGNAL;
    ctx->state = WZC_STATE_HARD_RESET;

    if (!(ctx->ctl_flags & INTFCTL_ENABLED) &&
        !(ctx->ctl_flags & INTFCTL_INTERNAL_INITFAILNOTIF)) {
        ctx->ctl_flags |= INTFCTL_INTERNAL_INITFAILNOTIF;
    }
    return ERROR_CONTINUE;
}

static uint32_t wzc_state_hard_reset(wzc_intf_context_t *ctx) {
    wzc_zero_bytes(ctx->current.mac, NDIS_802_11_MAC_LEN);
    ctx->nc_status = NCS_CONNECTING;
    ctx->session_handle++;

    /* On hard reset, free current selection list */
    ctx->s_count = 0u;
    ctx->s_index = 0u;

    ctx->state = WZC_STATE_SOFT_RESET;
    return ERROR_CONTINUE;
}

static uint32_t wzc_state_soft_reset(wzc_intf_context_t *ctx) {
    ctx->stats[WZC_STAT_SCANS]++;
    if (ctx->oid_scan_ok) {
        ctx->ctl_flags &= ~INTFCTL_INTERNAL_NO_DELAY;
        wzc_set_timer(ctx, TMMS_Tr);
        return ERROR_SUCCESS;
    }

    if (!(ctx->ctl_flags & INTFCTL_INTERNAL_NO_DELAY)) {
        ctx->ctl_flags |= INTFCTL_INTERNAL_NO_DELAY;
        ctx->state = WZC_STATE_DELAY_SOFT_RESET;
    } else {
        ctx->ctl_flags &= ~(INTFCTL_INTERNAL_NO_DELAY | INTFCTL_INTERNAL_SIGNAL);
        ctx->state = WZC_STATE_QUERY;
    }
    return ERROR_CONTINUE;
}

static uint32_t wzc_state_delay_soft_reset(wzc_intf_context_t *ctx) {
    wzc_set_timer(ctx, TMMS_Td);
    return ERROR_SUCCESS;
}

static uint32_t wzc_state_query(wzc_intf_context_t *ctx) {
    ctx->stats[WZC_STAT_QUERIES]++;
    if (!ctx->oid_query_ok) {
        ctx->ctl_flags &= ~(INTFCTL_OIDSSUPP | INTFCTL_INTERNAL_SIGNAL);
        ctx->state = WZC_STATE_FAILED;
        return ERROR_CONTINUE;
    }

    ctx->ctl_flags |= INTFCTL_OIDSSUPP;
    wzc_deprecate_blocked_list_internal(ctx);
    (void)wzc_build_select_list_internal(ctx);

    {
        uint32_t sel_idx = 0u;
        if (wzc_changed_select_list_internal(
                ctx, g_scratch_slist, g_scratch_s_count, g_scratch_s_index, &sel_idx)) {
            uint32_t i;
            ctx->s_count = g_scratch_s_count;
            for (i = 0u; i < g_scratch_s_count; i++) {
                wzc_copy_config(&ctx->s_list[i], &g_scratch_slist[i]);
            }
            ctx->ctl_flags &= ~INTFCTL_INTERNAL_ONE_TIME;
            if (ctx->p_index < ctx->p_count) {
                ctx->p_index = ctx->p_count;
                ctx->ctl_flags |= INTFCTL_INTERNAL_ONE_TIME;
            }
            ctx->s_index = (ctx->s_count > 0u) ? sel_idx : 0u;
            ctx->state = WZC_STATE_ITERATE;
        } else {
            if (ctx->ctl_flags & INTFCTL_INTERNAL_FAKE_WKEY) {
                ctx->state = WZC_STATE_CFG_HARD_KEY;
            } else {
                ctx->state = WZC_STATE_CONFIGURED;
            }
        }
    }
    return ERROR_CONTINUE;
}

static uint32_t wzc_state_iterate(wzc_intf_context_t *ctx) {
    ctx->session_handle++;

    if (!(ctx->ctl_flags & INTFCTL_ENABLED) ||
        ctx->s_count == 0u ||
        ctx->s_index >= ctx->s_count ||
        (ctx->s_list[ctx->s_index].ctl_flags & WZCCTL_INTERNAL_DELETED)) {
        ctx->state = WZC_STATE_FAILED;
        return ERROR_CONTINUE;
    }

    {
        wzc_wlan_config_t *cfg = &ctx->s_list[ctx->s_index];
        ctx->nc_status = NCS_CONNECTING;

        if (cfg->ssid.ssid_len != ctx->current.ssid.ssid_len ||
            !wzc_eq_bytes(cfg->ssid.ssid, ctx->current.ssid.ssid, cfg->ssid.ssid_len)) {
            ctx->stats[WZC_STAT_DHCP_RELEASES]++;
        }

        if (ctx->oid_set_ok) {
            /* Mark whether a fake WEP key is used when AP requires privacy without a key */
            if (cfg->privacy && !(cfg->ctl_flags & WZCCTL_WEPK_PRESENT)) {
                ctx->ctl_flags |= INTFCTL_INTERNAL_FAKE_WKEY;
            } else {
                ctx->ctl_flags &= ~INTFCTL_INTERNAL_FAKE_WKEY;
            }
            wzc_copy_bytes(ctx->current.ssid.ssid, cfg->ssid.ssid, cfg->ssid.ssid_len);
            ctx->current.ssid.ssid_len = cfg->ssid.ssid_len;
            ctx->current.infra_mode = cfg->infra_mode;
            ctx->current.privacy = cfg->privacy;
            wzc_set_timer(ctx, TMMS_Tp);
            return ERROR_SUCCESS;
        }

        ctx->ctl_flags |= INTFCTL_INTERNAL_FORCE_CFGREM;
        ctx->state = WZC_STATE_CFG_REMOVE;
        return ERROR_CONTINUE;
    }
}

static uint32_t wzc_state_configured(wzc_intf_context_t *ctx) {
    ctx->ctl_flags &= ~INTFCTL_INTERNAL_FAKE_WKEY;
    wzc_set_timer(ctx, TMMS_Tc);
    return ERROR_SUCCESS;
}

static uint32_t wzc_state_failed(wzc_intf_context_t *ctx) {
    ctx->stats[WZC_STAT_FAILURES]++;

    if ((ctx->ctl_flags & INTFCTL_OIDSSUPP) &&
        (ctx->ctl_flags & INTFCTL_ENABLED)) {
        if (!(ctx->ctl_flags & INTFCTL_INTERNAL_INITFAILNOTIF)) {
            ctx->ctl_flags |= INTFCTL_INTERNAL_INITFAILNOTIF;
        }
        ctx->nc_status = NCS_MEDIA_DISCONNECTED;

        if (ctx->ctl_flags & INTFCTL_INTERNAL_SIGNAL) {
            uint32_t i;
            uint32_t visible_non_null = 0u;
            ctx->ctl_flags &= ~INTFCTL_INTERNAL_SIGNAL;
            for (i = 0u; i < ctx->v_count; i++) {
                if (!wzc_is_null_buffer(ctx->v_list[i].ssid.ssid, ctx->v_list[i].ssid.ssid_len)) {
                    visible_non_null++;
                }
            }
            ctx->last_balloon_visible_count = visible_non_null;
            ctx->stats[WZC_STAT_BALLOONS_SENT]++;
        }

        wzc_zero_bytes(ctx->current.ssid.ssid, NDIS_802_11_MAX_SSID_LEN);
        ctx->current.ssid.ssid_len = 0u;

        wzc_update_blocked_list_internal(ctx);
    }

    ctx->session_handle++;

    if (ctx->ctl_flags & INTFCTL_OIDSSUPP) {
        wzc_set_timer(ctx, TMMS_Tf);
    }
    return ERROR_SUCCESS;
}

static uint32_t wzc_state_cfg_remove(wzc_intf_context_t *ctx) {
    wzc_wlan_config_t *cfg;
    uint32_t connect_ok = 0u;

    ctx->stats[WZC_STAT_CONFIG_REMOVES]++;
    if (ctx->s_count == 0u || ctx->s_index >= ctx->s_count) {
        ctx->state = WZC_STATE_FAILED;
        return ERROR_CONTINUE;
    }

    cfg = &ctx->s_list[ctx->s_index];

    if (ctx->ctl_flags & INTFCTL_INTERNAL_FORCE_CFGREM) {
        connect_ok = 0u;
    } else if (cfg->ctl_flags & WZCCTL_INTERNAL_FORCE_CONNECT) {
        connect_ok = 1u;
    } else if (ctx->media_state == MEDIA_STATE_CONNECTED) {
        connect_ok = 1u;
    }

    if (connect_ok) {
        ctx->state = WZC_STATE_NOTIFY;
        return ERROR_CONTINUE;
    }

    if (ctx->ctl_flags & INTFCTL_INTERNAL_FORCE_CFGREM) {
        cfg->ctl_flags &= ~WZCCTL_INTERNAL_FORCE_CONNECT;
        cfg->ctl_flags |= WZCCTL_INTERNAL_BLOCKED;
    }

    if (cfg->infra_mode == Ndis802_11IBSS &&
        !(cfg->ctl_flags & WZCCTL_INTERNAL_FORCE_CONNECT) &&
        !(ctx->ctl_flags & INTFCTL_INTERNAL_FORCE_CFGREM)) {
        cfg->ctl_flags |= WZCCTL_INTERNAL_FORCE_CONNECT;
    }

    cfg->ctl_flags |= WZCCTL_INTERNAL_DELETED;
    ctx->ctl_flags &= ~INTFCTL_INTERNAL_FORCE_CFGREM;

    if (ctx->ctl_flags & INTFCTL_INTERNAL_ONE_TIME) {
        ctx->s_index = ctx->s_count - 1u;
        ctx->ctl_flags &= ~INTFCTL_INTERNAL_ONE_TIME;
    }

    {
        uint32_t next_idx = (ctx->s_index + 1u) % ctx->s_count;
        while (next_idx != ctx->s_index) {
            if (!(ctx->s_list[next_idx].ctl_flags & WZCCTL_INTERNAL_DELETED)) {
                break;
            }
            next_idx = (next_idx + 1u) % ctx->s_count;
        }

        if (ctx->s_list[next_idx].ctl_flags & WZCCTL_INTERNAL_DELETED) {
            uint32_t found = 0u;
            uint32_t i;
            for (i = 0u; i < ctx->s_count; i++) {
                if (ctx->s_list[i].ctl_flags & WZCCTL_INTERNAL_FORCE_CONNECT) {
                    ctx->s_list[i].ctl_flags &= ~WZCCTL_INTERNAL_DELETED;
                    if (!found) {
                        ctx->s_index = i;
                        found = 1u;
                    }
                }
            }
        } else {
            ctx->s_index = next_idx;
        }
    }

    ctx->state = WZC_STATE_ITERATE;
    return ERROR_CONTINUE;
}

static uint32_t wzc_state_cfg_preserve(wzc_intf_context_t *ctx) {
    ctx->stats[WZC_STAT_CONFIG_PRESERVES]++;
    if (ctx->s_count == 0u || ctx->s_index >= ctx->s_count) {
        ctx->state = WZC_STATE_FAILED;
        return ERROR_CONTINUE;
    }

    if (!(ctx->ctl_flags & INTFCTL_INTERNAL_ONE_TIME)) {
        uint32_t i;
        uint32_t next_idx = (ctx->s_index + 1u) % ctx->s_count;
        for (i = 0u; i < ctx->s_count; i++) {
            if (!(ctx->s_list[next_idx].ctl_flags & WZCCTL_INTERNAL_DELETED)) {
                break;
            }
            next_idx = (next_idx + 1u) % ctx->s_count;
        }
        if (i == ctx->s_count) {
            ctx->s_count = 0u;
            ctx->s_index = 0u;
        } else {
            ctx->s_index = next_idx;
        }
    }

    ctx->state = WZC_STATE_ITERATE;
    return ERROR_CONTINUE;
}

static uint32_t wzc_state_cfg_hard_key(wzc_intf_context_t *ctx) {
    wzc_set_timer(ctx, TMMS_Tc);
    return ERROR_SUCCESS;
}

static uint32_t wzc_state_notify(wzc_intf_context_t *ctx) {
    wzc_wlan_config_t *scfg;

    if (ctx->s_count == 0u || ctx->s_index >= ctx->s_count) {
        ctx->state = WZC_STATE_FAILED;
        return ERROR_CONTINUE;
    }

    scfg = &ctx->s_list[ctx->s_index];
    ctx->nc_status = NCS_CONNECTED;
    ctx->stats[WZC_STAT_NOTIFS_SENT]++;
    ctx->stats[WZC_STAT_DHCP_REFRESHES]++;
    ctx->ctl_flags |= (INTFCTL_INTERNAL_SIGNAL | INTFCTL_INTERNAL_BLK_MEDIACONN);

    if (scfg->privacy && (ctx->ctl_flags & INTFCTL_INTERNAL_FAKE_WKEY)) {
        ctx->state = WZC_STATE_CFG_HARD_KEY;
    } else {
        ctx->state = WZC_STATE_CONFIGURED;
    }
    return ERROR_CONTINUE;
}

static uint32_t wzc_run_state_handler(wzc_intf_context_t *ctx) {
    ctx->stats[WZC_STAT_TRANSITIONS]++;
    switch (ctx->state) {
        case WZC_STATE_INIT:             return wzc_state_init(ctx);
        case WZC_STATE_HARD_RESET:       return wzc_state_hard_reset(ctx);
        case WZC_STATE_SOFT_RESET:       return wzc_state_soft_reset(ctx);
        case WZC_STATE_DELAY_SOFT_RESET: return wzc_state_delay_soft_reset(ctx);
        case WZC_STATE_QUERY:            return wzc_state_query(ctx);
        case WZC_STATE_ITERATE:          return wzc_state_iterate(ctx);
        case WZC_STATE_NOTIFY:           return wzc_state_notify(ctx);
        case WZC_STATE_CFG_HARD_KEY:     return wzc_state_cfg_hard_key(ctx);
        case WZC_STATE_CONFIGURED:       return wzc_state_configured(ctx);
        case WZC_STATE_CFG_REMOVE:       return wzc_state_cfg_remove(ctx);
        case WZC_STATE_CFG_PRESERVE:     return wzc_state_cfg_preserve(ctx);
        case WZC_STATE_FAILED:           return wzc_state_failed(ctx);
        default:                         return ERROR_INVALID_PARAMETER;
    }
}

/* --- Exported API --- */

WZC_EXPORT uint32_t wzc_stage_buf_ptr(void) {
    return (uint32_t)(uintptr_t)&g_stage_buf[0];
}

WZC_EXPORT uint32_t wzc_stage_buf_size(void) {
    return WZC_STAGE_BUF_SIZE;
}

WZC_EXPORT void wzc_reset_all(void) {
    wzc_zero_bytes((uint8_t *)g_intfs, (uint32_t)sizeof(g_intfs));
    wzc_zero_bytes(g_stage_buf, WZC_STAGE_BUF_SIZE);
    wzc_zero_bytes((uint8_t *)g_scratch_slist, (uint32_t)sizeof(g_scratch_slist));
    wzc_zero_bytes((uint8_t *)g_scratch_blist, (uint32_t)sizeof(g_scratch_blist));
    g_scratch_s_count = 0u;
    g_scratch_s_index = 0u;
}

WZC_EXPORT uint32_t wzc_intf_create(void) {
    uint32_t i;
    for (i = 0u; i < WZC_MAX_INTFS; i++) {
        if (!g_intfs[i].used) {
            wzc_intf_context_t *ctx = &g_intfs[i];
            wzc_zero_bytes((uint8_t *)ctx, (uint32_t)sizeof(wzc_intf_context_t));
            ctx->used = 1u;
            /* Default from intflist.c: INTFCTL_ENABLED | Ndis802_11AutoUnknown */
            ctx->ctl_flags = (INTFCTL_ENABLED | Ndis802_11AutoUnknown);
            ctx->state = WZC_STATE_INIT;
            ctx->nc_status = NCS_DISCONNECTED;
            ctx->media_state = MEDIA_STATE_DISCONNECTED;
            ctx->physical_media_type = NdisPhysicalMediumWirelessLan;
            ctx->timer_ms = TMMS_INFINITE;
            ctx->oid_scan_ok = 1u;
            ctx->oid_query_ok = 1u;
            ctx->oid_set_ok = 1u;
            return i + 1u;
        }
    }
    return 0u;
}

static wzc_intf_context_t *wzc_get_intf(uint32_t handle) {
    if (handle == 0u || handle > WZC_MAX_INTFS) {
        return (wzc_intf_context_t *)0;
    }
    if (!g_intfs[handle - 1u].used) {
        return (wzc_intf_context_t *)0;
    }
    return &g_intfs[handle - 1u];
}

WZC_EXPORT uint32_t wzc_intf_destroy(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    wzc_zero_bytes((uint8_t *)ctx, (uint32_t)sizeof(wzc_intf_context_t));
    return ERROR_SUCCESS;
}

WZC_EXPORT uint32_t wzc_intf_get_state(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    return ctx ? ctx->state : 0xFFFFFFFFu;
}

WZC_EXPORT uint32_t wzc_intf_get_nc_status(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    return ctx ? ctx->nc_status : 0xFFFFFFFFu;
}

WZC_EXPORT uint32_t wzc_intf_get_ctl_flags(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    return ctx ? ctx->ctl_flags : 0u;
}

WZC_EXPORT uint32_t wzc_intf_set_ctl_flags(uint32_t handle, uint32_t public_flags) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    ctx->ctl_flags = (ctx->ctl_flags & INTFCTL_INTERNAL_MASK) | (public_flags & INTFCTL_PUBLIC_MASK);
    return ERROR_SUCCESS;
}

WZC_EXPORT uint32_t wzc_intf_get_session_handle(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    return ctx ? ctx->session_handle : 0u;
}

WZC_EXPORT uint32_t wzc_intf_get_timer_ms(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    return ctx ? ctx->timer_ms : TMMS_INFINITE;
}

WZC_EXPORT uint32_t wzc_intf_get_timer_active(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return 0u;
    }
    return (ctx->ctl_flags & INTFCTL_INTERNAL_TM_ON) ? 1u : 0u;
}

WZC_EXPORT uint32_t wzc_intf_set_media_state(uint32_t handle, uint32_t media_state) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    ctx->media_state = media_state;
    return ERROR_SUCCESS;
}

WZC_EXPORT uint32_t wzc_intf_set_physical_media(uint32_t handle, uint32_t phys_media) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    ctx->physical_media_type = phys_media;
    return ERROR_SUCCESS;
}

WZC_EXPORT uint32_t wzc_intf_set_oid_caps(uint32_t handle, uint32_t scan_ok, uint32_t query_ok, uint32_t set_ok) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    ctx->oid_scan_ok = scan_ok ? 1u : 0u;
    ctx->oid_query_ok = query_ok ? 1u : 0u;
    ctx->oid_set_ok = set_ok ? 1u : 0u;
    return ERROR_SUCCESS;
}

WZC_EXPORT uint32_t wzc_intf_set_local_mac_from_stage(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    wzc_copy_bytes(ctx->local_mac, g_stage_buf, NDIS_802_11_MAC_LEN);
    return ERROR_SUCCESS;
}

WZC_EXPORT uint32_t wzc_intf_get_last_error(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    return ctx ? ctx->last_error : ERROR_INVALID_HANDLE;
}

WZC_EXPORT uint32_t wzc_intf_get_stat(uint32_t handle, uint32_t stat_id) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx || stat_id >= WZC_STAT_MAX) {
        return 0u;
    }
    return ctx->stats[stat_id];
}

WZC_EXPORT uint32_t wzc_intf_get_balloon_count(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    return ctx ? ctx->last_balloon_visible_count : 0u;
}

WZC_EXPORT uint32_t wzc_intf_clear_list(uint32_t handle, uint32_t list_id) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    switch (list_id) {
        case WZC_LIST_VISIBLE:
            ctx->v_count = 0u;
            break;
        case WZC_LIST_PREFERRED:
            ctx->p_count = 0u;
            ctx->p_index = 0u;
            break;
        case WZC_LIST_SELECTED:
            ctx->s_count = 0u;
            ctx->s_index = 0u;
            break;
        case WZC_LIST_BLOCKED:
            ctx->b_count = 0u;
            break;
        default:
            return ERROR_INVALID_PARAMETER;
    }
    return ERROR_SUCCESS;
}

WZC_EXPORT uint32_t wzc_intf_get_list_count(uint32_t handle, uint32_t list_id) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return 0u;
    }
    switch (list_id) {
        case WZC_LIST_VISIBLE:   return ctx->v_count;
        case WZC_LIST_PREFERRED: return ctx->p_count;
        case WZC_LIST_SELECTED:  return ctx->s_count;
        case WZC_LIST_BLOCKED:   return ctx->b_count;
        default:                 return 0u;
    }
}

WZC_EXPORT uint32_t wzc_intf_get_selected_index(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    return ctx ? ctx->s_index : 0u;
}

WZC_EXPORT uint32_t wzc_intf_set_preferred_start_index(uint32_t handle, uint32_t idx) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    ctx->p_index = idx;
    return ERROR_SUCCESS;
}

/*
 * Adds an entry to visible/preferred/blocked list using g_stage_buf:
 *   [0..31]  SSID bytes (up to ssid_len)
 *   [32..37] BSSID MAC bytes
 *   [38..69] WEP key material bytes (up to key_len)
 */
WZC_EXPORT uint32_t wzc_intf_add_config(
    uint32_t handle,
    uint32_t list_id,
    uint32_t ssid_len,
    uint32_t infra_mode,
    uint32_t auth_mode,
    uint32_t privacy,
    uint32_t ctl_flags,
    uint32_t key_index,
    uint32_t key_len,
    uint32_t rssi_u32)
{
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    wzc_wlan_config_t *dst;

    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    if (ssid_len > NDIS_802_11_MAX_SSID_LEN || key_len > WZCCTL_MAX_WEPK_MATERIAL) {
        return ERROR_INVALID_PARAMETER;
    }

    switch (list_id) {
        case WZC_LIST_VISIBLE:
            if (ctx->v_count >= WZC_MAX_VISIBLE) {
                return ERROR_NOT_ENOUGH_MEMORY;
            }
            dst = &ctx->v_list[ctx->v_count++];
            break;
        case WZC_LIST_PREFERRED:
            if (ctx->p_count >= WZC_MAX_PREFERRED) {
                return ERROR_NOT_ENOUGH_MEMORY;
            }
            dst = &ctx->p_list[ctx->p_count++];
            ctx->p_index = ctx->p_count;
            break;
        case WZC_LIST_BLOCKED:
            if (ctx->b_count >= WZC_MAX_BLOCKED) {
                return ERROR_NOT_ENOUGH_MEMORY;
            }
            dst = &ctx->b_list[ctx->b_count++];
            break;
        default:
            return ERROR_INVALID_PARAMETER;
    }

    wzc_zero_config(dst);
    dst->ctl_flags = ctl_flags;
    dst->ssid.ssid_len = ssid_len;
    if (ssid_len > 0u) {
        wzc_copy_bytes(dst->ssid.ssid, &g_stage_buf[0], ssid_len);
    }
    wzc_copy_bytes(dst->mac, &g_stage_buf[32], NDIS_802_11_MAC_LEN);
    dst->privacy = privacy;
    dst->rssi = (int32_t)rssi_u32;
    dst->infra_mode = infra_mode;
    dst->auth_mode = auth_mode;
    dst->key_index = key_index;
    dst->key_length = key_len;
    if (key_len > 0u) {
        wzc_copy_bytes(dst->key_material, &g_stage_buf[38], key_len);
    }
    if (list_id == WZC_LIST_BLOCKED) {
        dst->reserved[0] = (uint8_t)WZC_INTERNAL_BLOCKED_TTL;
    }
    NWB_SET_AUTHMODE(dst, auth_mode & NWB_AUTHMODE_MASK);
    return ERROR_SUCCESS;
}

static const wzc_wlan_config_t *wzc_get_list_entry(
    const wzc_intf_context_t *ctx,
    uint32_t list_id,
    uint32_t idx)
{
    switch (list_id) {
        case WZC_LIST_VISIBLE:   return (idx < ctx->v_count) ? &ctx->v_list[idx] : (const wzc_wlan_config_t *)0;
        case WZC_LIST_PREFERRED: return (idx < ctx->p_count) ? &ctx->p_list[idx] : (const wzc_wlan_config_t *)0;
        case WZC_LIST_SELECTED:  return (idx < ctx->s_count) ? &ctx->s_list[idx] : (const wzc_wlan_config_t *)0;
        case WZC_LIST_BLOCKED:   return (idx < ctx->b_count) ? &ctx->b_list[idx] : (const wzc_wlan_config_t *)0;
        default:                 return (const wzc_wlan_config_t *)0;
    }
}

WZC_EXPORT uint32_t wzc_intf_get_entry_category(uint32_t handle, uint32_t list_id, uint32_t idx) {
    const wzc_intf_context_t *ctx = wzc_get_intf(handle);
    const wzc_wlan_config_t *cfg = ctx ? wzc_get_list_entry(ctx, list_id, idx) : (const wzc_wlan_config_t *)0;
    return cfg ? NWB_GET_SELCATEG(cfg) : eN;
}

WZC_EXPORT uint32_t wzc_intf_get_entry_flags(uint32_t handle, uint32_t list_id, uint32_t idx) {
    const wzc_intf_context_t *ctx = wzc_get_intf(handle);
    const wzc_wlan_config_t *cfg = ctx ? wzc_get_list_entry(ctx, list_id, idx) : (const wzc_wlan_config_t *)0;
    return cfg ? cfg->ctl_flags : 0u;
}

WZC_EXPORT uint32_t wzc_intf_get_entry_infra(uint32_t handle, uint32_t list_id, uint32_t idx) {
    const wzc_intf_context_t *ctx = wzc_get_intf(handle);
    const wzc_wlan_config_t *cfg = ctx ? wzc_get_list_entry(ctx, list_id, idx) : (const wzc_wlan_config_t *)0;
    return cfg ? cfg->infra_mode : Ndis802_11InfrastructureMax;
}

WZC_EXPORT uint32_t wzc_intf_get_entry_ttl(uint32_t handle, uint32_t list_id, uint32_t idx) {
    const wzc_intf_context_t *ctx = wzc_get_intf(handle);
    const wzc_wlan_config_t *cfg = ctx ? wzc_get_list_entry(ctx, list_id, idx) : (const wzc_wlan_config_t *)0;
    return cfg ? (uint32_t)cfg->reserved[0] : 0u;
}

WZC_EXPORT uint32_t wzc_intf_get_entry_ssid_len(uint32_t handle, uint32_t list_id, uint32_t idx) {
    const wzc_intf_context_t *ctx = wzc_get_intf(handle);
    const wzc_wlan_config_t *cfg = ctx ? wzc_get_list_entry(ctx, list_id, idx) : (const wzc_wlan_config_t *)0;
    return cfg ? cfg->ssid.ssid_len : 0u;
}

WZC_EXPORT uint32_t wzc_intf_read_entry_to_stage(uint32_t handle, uint32_t list_id, uint32_t idx) {
    const wzc_intf_context_t *ctx = wzc_get_intf(handle);
    const wzc_wlan_config_t *cfg = ctx ? wzc_get_list_entry(ctx, list_id, idx) : (const wzc_wlan_config_t *)0;
    if (!cfg) {
        return ERROR_NOT_FOUND;
    }
    wzc_zero_bytes(g_stage_buf, WZC_STAGE_BUF_SIZE);
    wzc_copy_bytes(&g_stage_buf[0], cfg->ssid.ssid, cfg->ssid.ssid_len);
    wzc_copy_bytes(&g_stage_buf[32], cfg->mac, NDIS_802_11_MAC_LEN);
    wzc_copy_bytes(&g_stage_buf[38], cfg->key_material, cfg->key_length);
    return ERROR_SUCCESS;
}

WZC_EXPORT uint32_t wzc_build_select_list(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    uint32_t i;
    uint32_t total;
    if (!ctx) {
        return 0u;
    }
    total = wzc_build_select_list_internal(ctx);
    ctx->s_count = total;
    ctx->s_index = (g_scratch_s_index < total) ? g_scratch_s_index : 0u;
    for (i = 0u; i < total; i++) {
        wzc_copy_config(&ctx->s_list[i], &g_scratch_slist[i]);
    }
    return total;
}

WZC_EXPORT uint32_t wzc_find_config(
    uint32_t handle,
    uint32_t list_id,
    uint32_t ssid_len,
    uint32_t infra_mode,
    uint32_t start_idx)
{
    const wzc_intf_context_t *ctx = wzc_get_intf(handle);
    wzc_wlan_config_t target;
    int32_t found = -1;

    if (!ctx || ssid_len > NDIS_802_11_MAX_SSID_LEN) {
        return 0xFFFFFFFFu;
    }
    wzc_zero_config(&target);
    target.ssid.ssid_len = ssid_len;
    target.infra_mode = infra_mode;
    if (ssid_len > 0u) {
        wzc_copy_bytes(target.ssid.ssid, &g_stage_buf[0], ssid_len);
    }

    switch (list_id) {
        case WZC_LIST_VISIBLE:   found = wzc_find_config_in(ctx->v_list, ctx->v_count, &target, start_idx); break;
        case WZC_LIST_PREFERRED: found = wzc_find_config_in(ctx->p_list, ctx->p_count, &target, start_idx); break;
        case WZC_LIST_SELECTED:  found = wzc_find_config_in(ctx->s_list, ctx->s_count, &target, start_idx); break;
        case WZC_LIST_BLOCKED:   found = wzc_find_config_in(ctx->b_list, ctx->b_count, &target, start_idx); break;
        default: return 0xFFFFFFFFu;
    }
    return (found >= 0) ? (uint32_t)found : 0xFFFFFFFFu;
}

WZC_EXPORT uint32_t wzc_match_configs(
    uint32_t handle,
    uint32_t list_a,
    uint32_t idx_a,
    uint32_t list_b,
    uint32_t idx_b)
{
    const wzc_intf_context_t *ctx = wzc_get_intf(handle);
    const wzc_wlan_config_t *a;
    const wzc_wlan_config_t *b;
    uint32_t wep_diff_only = 0u;
    uint32_t eq;

    if (!ctx) {
        return WZC_MATCH_MISMATCH;
    }
    a = wzc_get_list_entry(ctx, list_a, idx_a);
    b = wzc_get_list_entry(ctx, list_b, idx_b);
    if (!a || !b) {
        return WZC_MATCH_MISMATCH;
    }
    eq = wzc_match_config_internal(a, b, &wep_diff_only);
    if (eq) {
        return WZC_MATCH_EXACT;
    }
    return wep_diff_only ? WZC_MATCH_WEP_DIFF_ONLY : WZC_MATCH_MISMATCH;
}

WZC_EXPORT uint32_t wzc_update_blocked_list(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    wzc_update_blocked_list_internal(ctx);
    return ctx->b_count;
}

WZC_EXPORT uint32_t wzc_deprecate_blocked_list(uint32_t handle) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    wzc_deprecate_blocked_list_internal(ctx);
    return ctx->b_count;
}

/*
 * XOR-scrambles or unscrambles WEP key material in g_stage_buf[0..31] using
 * NT 5.1 formula from LstGenInitialSessionKeys (intflist.c):
 *   out[i] = in[i] ^ g_chFakeKeyMaterial[(7 * i) % 13]
 */
WZC_EXPORT uint32_t wzc_scramble_wep_key_stage(uint32_t len) {
    uint32_t i;
    if (len > WZCCTL_MAX_WEPK_MATERIAL) {
        return ERROR_INVALID_PARAMETER;
    }
    for (i = 0u; i < len; i++) {
        g_stage_buf[i] ^= g_fake_key_material[(7u * i) % 13u];
    }
    return ERROR_SUCCESS;
}

/* --- StateDispatchEvent (net/layer2svc/zeroconf/server/state.c) --- */
WZC_EXPORT uint32_t wzc_dispatch_event(uint32_t handle, uint32_t event_id, uint32_t event_data) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    uint32_t err = ERROR_SUCCESS;
    uint32_t steps = 0u;

    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }

    switch (event_id) {
        case eEventAdd:
            ctx->state = WZC_STATE_INIT;
            err = ERROR_CONTINUE;
            break;

        case eEventRemove:
            wzc_set_timer(ctx, TMMS_INFINITE);
            ctx->nc_status = NCS_DISCONNECTED;
            ctx->s_count = 0u;
            ctx->s_index = 0u;
            ctx->last_error = ERROR_SUCCESS;
            return ERROR_SUCCESS;

        case eEventTimeout:
            ctx->stats[WZC_STAT_TIMEOUTS]++;
            if (ctx->state == WZC_STATE_SOFT_RESET) {
                ctx->state = WZC_STATE_QUERY;
                err = ERROR_CONTINUE;
            } else if (ctx->state == WZC_STATE_DELAY_SOFT_RESET) {
                ctx->state = WZC_STATE_SOFT_RESET;
                err = ERROR_CONTINUE;
            } else if (ctx->state == WZC_STATE_FAILED) {
                ctx->state = WZC_STATE_HARD_RESET;
                err = ERROR_CONTINUE;
            } else if (ctx->state == WZC_STATE_ITERATE) {
                ctx->state = WZC_STATE_CFG_REMOVE;
                err = ERROR_CONTINUE;
            } else if (ctx->state == WZC_STATE_CONFIGURED ||
                       ctx->state == WZC_STATE_CFG_HARD_KEY) {
                ctx->state = WZC_STATE_SOFT_RESET;
                err = ERROR_CONTINUE;
            }
            break;

        case eEventConnect:
            ctx->stats[WZC_STAT_CONNECTS]++;
            ctx->media_state = MEDIA_STATE_CONNECTED;
            if (ctx->state == WZC_STATE_ITERATE) {
                ctx->state = WZC_STATE_NOTIFY;
                err = ERROR_CONTINUE;
            }
            break;

        case eEventDisconnect:
            ctx->stats[WZC_STAT_DISCONNECTS]++;
            ctx->media_state = MEDIA_STATE_DISCONNECTED;
            if (ctx->state == WZC_STATE_SOFT_RESET ||
                ctx->state == WZC_STATE_CONFIGURED ||
                ctx->state == WZC_STATE_CFG_HARD_KEY) {
                ctx->state = WZC_STATE_HARD_RESET;
                err = ERROR_CONTINUE;
            }
            break;

        case eEventCmdRefresh:
            if (ctx->state != WZC_STATE_CONFIGURED &&
                ctx->state != WZC_STATE_CFG_HARD_KEY &&
                ctx->state != WZC_STATE_SOFT_RESET &&
                ctx->state != WZC_STATE_DELAY_SOFT_RESET) {
                ctx->state = WZC_STATE_HARD_RESET;
                err = ERROR_CONTINUE;
            } else if (ctx->state == WZC_STATE_CONFIGURED ||
                       ctx->state == WZC_STATE_CFG_HARD_KEY) {
                ctx->state = (event_data & INTF_LIST_SCAN) ? WZC_STATE_SOFT_RESET : WZC_STATE_QUERY;
                err = ERROR_CONTINUE;
            }
            break;

        case eEventCmdReset:
            ctx->b_count = 0u;
            ctx->state = WZC_STATE_HARD_RESET;
            err = ERROR_CONTINUE;
            break;

        case eEventCmdCfgDelete:
        case eEventCmdCfgNext:
            if (ctx->state == WZC_STATE_CONFIGURED ||
                ctx->state == WZC_STATE_CFG_HARD_KEY ||
                ctx->state == WZC_STATE_SOFT_RESET) {
                if (event_id == eEventCmdCfgDelete) {
                    ctx->ctl_flags |= INTFCTL_INTERNAL_FORCE_CFGREM;
                    ctx->state = WZC_STATE_CFG_REMOVE;
                } else {
                    ctx->state = WZC_STATE_CFG_PRESERVE;
                }
                err = ERROR_CONTINUE;
            }
            break;

        case eEventCmdCfgNoop:
            if (ctx->state == WZC_STATE_CFG_HARD_KEY) {
                ctx->ctl_flags |= INTFCTL_INTERNAL_FORCE_CFGREM;
                ctx->state = WZC_STATE_CFG_REMOVE;
                err = ERROR_CONTINUE;
            }
            break;

        default:
            ctx->last_error = ERROR_INVALID_PARAMETER;
            return ERROR_INVALID_PARAMETER;
    }

    if (err == ERROR_CONTINUE) {
        wzc_set_timer(ctx, TMMS_INFINITE);
    }

    while (err == ERROR_CONTINUE && steps < WZC_MAX_TRANSITIONS_PER_EVENT) {
        err = wzc_run_state_handler(ctx);
        steps++;
    }

    ctx->last_error = err;
    return err;
}

WZC_EXPORT uint32_t wzc_tick_ms(uint32_t handle, uint32_t delta_ms) {
    wzc_intf_context_t *ctx = wzc_get_intf(handle);
    if (!ctx) {
        return ERROR_INVALID_HANDLE;
    }
    if (!(ctx->ctl_flags & INTFCTL_INTERNAL_TM_ON) || ctx->timer_ms == TMMS_INFINITE) {
        return ERROR_SUCCESS;
    }
    if (delta_ms >= ctx->timer_ms) {
        ctx->timer_ms = 0u;
        return wzc_dispatch_event(handle, eEventTimeout, 0u);
    }
    ctx->timer_ms -= delta_ms;
    return ERROR_SUCCESS;
}

/* --- Constant accessors for verification/interop --- */
WZC_EXPORT uint32_t wzc_const_timer_ms(uint32_t which) {
    switch (which) {
        case 0u: return TMMS_Tr;
        case 1u: return TMMS_Tc;
        case 2u: return TMMS_Tp;
        case 3u: return TMMS_Tf;
        case 4u: return TMMS_Td;
        default: return TMMS_INFINITE;
    }
}

WZC_EXPORT uint32_t wzc_const_blocked_ttl(void) {
    return WZC_INTERNAL_BLOCKED_TTL;
}
