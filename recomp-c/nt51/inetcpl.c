/*
 * NT 5.1 (Windows XP SP1) Internet Options Control Panel (inetcpl.cpl)
 * zone policy, proxy bypass, privacy, cache, history, and TLS/SSL helpers
 * ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - shell/cpls/inetcpl/security.cpp:
 *       SecLevelToSliderPos, SliderPosToSecLevel, ZoneIndexToGuiIndex
 *   - shell/cpls/inetcpl/proxysup.cpp:
 *       cszLocalString ("<local>"), RemoveLocalFromExceptionList
 *   - shell/cpls/inetcpl/privacy.cpp:
 *       PRIVACY_LEVELS (6), SLIDER_LEVEL_CUSTOM (6), OnPrivacyInit
 *   - shell/cpls/inetcpl/cachecpl.cpp:
 *       CACHE_SIZE_CAP (32000 MB), CACHE_SIZE_MIN (1 MB)
 *   - shell/cpls/inetcpl/general.cpp:
 *       MAX_HISTORY_DAYS (999), DEFAULT_DAYS_TO_KEEP (14)
 *   - inetcore/published/inc/urlmon.idl:
 *       URLZONE_*, URLTEMPLATE_*, URLACTION_*, URLPOLICY_*
 *   - inetcore/published/inc/wininet.w:
 *       PRIVACY_TEMPLATE_NO_COOKIES (0) .. PRIVACY_TEMPLATE_LOW (5),
 *       PRIVACY_TEMPLATE_CUSTOM (100), PRIVACY_TEMPLATE_ADVANCED (101)
 *   - inetcore/wininet/http/cookiepolicy.cxx:
 *       P3P compact policy token evaluation
 *   - public/sdk/inc/schannel.h:
 *       SP_PROT_SSL2_CLIENT (0x08), SP_PROT_SSL3_CLIENT (0x20),
 *       SP_PROT_TLS1_CLIENT (0x80)
 *
 * Freestanding C module with zero host imports, plain ASCII only.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Scratch buffers (avoid large wasm32 stack frames) ---- */

#define INETCPL_BUF_SIZE 4096u

static uint8_t g_buf_a[INETCPL_BUF_SIZE];
static uint8_t g_buf_b[INETCPL_BUF_SIZE];

WASM_EXPORT uint8_t *inetcpl_get_buf_a(void) { return g_buf_a; }
WASM_EXPORT uint8_t *inetcpl_get_buf_b(void) { return g_buf_b; }
WASM_EXPORT uint32_t inetcpl_get_buf_size(void) { return INETCPL_BUF_SIZE; }

/* ---- Minimal freestanding ASCII helpers ---- */

static uint8_t ascii_lower(uint8_t c) {
    if (c >= 'A' && c <= 'Z') {
        return (uint8_t)(c + ('a' - 'A'));
    }
    return c;
}

static uint32_t ascii_eq_ci(const uint8_t *a, uint32_t a_len,
                            const uint8_t *b, uint32_t b_len) {
    uint32_t i;
    if (a_len != b_len) {
        return 0u;
    }
    for (i = 0u; i < a_len; i++) {
        if (ascii_lower(a[i]) != ascii_lower(b[i])) {
            return 0u;
        }
    }
    return 1u;
}

static uint32_t is_space(uint8_t c) {
    return (c == ' ' || c == '\t' || c == '\r' || c == '\n') ? 1u : 0u;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= '0' && c <= '9') ? 1u : 0u;
}

static uint32_t is_alpha(uint8_t c) {
    uint8_t lc = ascii_lower(c);
    return (lc >= 'a' && lc <= 'z') ? 1u : 0u;
}

static uint32_t is_host_char(uint8_t c) {
    uint8_t lc = ascii_lower(c);
    if ((lc >= 'a' && lc <= 'z') || (lc >= '0' && lc <= '9')) {
        return 1u;
    }
    return (c == '.' || c == '-' || c == '_') ? 1u : 0u;
}

static uint32_t parse_port_strict(const uint8_t *s, uint32_t len, uint32_t *out_port) {
    uint32_t i;
    uint32_t val = 0u;
    if (len == 0u || len > 5u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        if (!is_digit(s[i])) {
            return 0u;
        }
        val = val * 10u + (uint32_t)(s[i] - '0');
        if (val > 65535u) {
            return 0u;
        }
    }
    if (val == 0u) {
        return 0u;
    }
    if (out_port) {
        *out_port = val;
    }
    return 1u;
}

/* ---- URLZONE and URLTEMPLATE constants (urlmon.idl:2334-2355) ---- */

#define URLZONE_LOCAL_MACHINE   0u
#define URLZONE_INTRANET        1u
#define URLZONE_TRUSTED         2u
#define URLZONE_INTERNET        3u
#define URLZONE_UNTRUSTED       4u

#define URLTEMPLATE_CUSTOM      0x00000000u
#define URLTEMPLATE_LOW         0x00010000u
#define URLTEMPLATE_MEDLOW      0x00010500u
#define URLTEMPLATE_MEDIUM      0x00011000u
#define URLTEMPLATE_HIGH        0x00012000u

/* Intranet flags matching inetcpl Security Intranet options */
#define INTRANET_FLAG_INCLUDE_LOCAL_NO_DOT  0x01u
#define INTRANET_FLAG_INCLUDE_UNC           0x02u
#define INTRANET_FLAG_TREAT_LOOPBACK_LOCAL  0x04u

/* URLACTION constants (urlmon.idl:2159-2239) */
#define URLACTION_DOWNLOAD_SIGNED_ACTIVEX       0x00001001u
#define URLACTION_DOWNLOAD_UNSIGNED_ACTIVEX     0x00001004u
#define URLACTION_ACTIVEX_RUN                   0x00001200u
#define URLACTION_ACTIVEX_OVERRIDE_OBJECT_SAFETY 0x00001201u
#define URLACTION_SCRIPT_RUN                    0x00001400u
#define URLACTION_SCRIPT_JAVA_USE               0x00001402u
#define URLACTION_SCRIPT_SAFE_ACTIVEX           0x00001405u
#define URLACTION_HTML_MIXED_CONTENT            0x00001609u
#define URLACTION_SHELL_FILE_DOWNLOAD           0x00001803u
#define URLACTION_COOKIES                       0x00001A02u
#define URLACTION_COOKIES_SESSION               0x00001A03u
#define URLACTION_COOKIES_THIRD_PARTY           0x00001A05u
#define URLACTION_COOKIES_SESSION_THIRD_PARTY   0x00001A06u
#define URLACTION_COOKIES_ENABLED               0x00001A10u
#define URLACTION_JAVA_PERMISSIONS              0x00001C00u

/* URLPOLICY constants (urlmon.idl:2240-2298) */
#define URLPOLICY_ALLOW                         0x00000000u
#define URLPOLICY_QUERY                         0x00000001u
#define URLPOLICY_DISALLOW                      0x00000003u
#define URLPOLICY_MASK_PERMISSIONS              0x0000000Fu

#define URLPOLICY_JAVA_PROHIBIT                 0x00000000u
#define URLPOLICY_JAVA_HIGH                     0x00010000u
#define URLPOLICY_JAVA_MEDIUM                   0x00020000u
#define URLPOLICY_JAVA_LOW                      0x00030000u
#define URLPOLICY_JAVA_CUSTOM                   0x00800000u

/* ---- Privacy constants (privacy.cpp:1152-1153, wininet.w:3851-3860) ---- */

#define PRIVACY_LEVELS                  6u
#define SLIDER_LEVEL_CUSTOM             6u

#define PRIVACY_TEMPLATE_NO_COOKIES     0u
#define PRIVACY_TEMPLATE_HIGH           1u
#define PRIVACY_TEMPLATE_MEDIUM_HIGH    2u
#define PRIVACY_TEMPLATE_MEDIUM         3u
#define PRIVACY_TEMPLATE_MEDIUM_LOW     4u
#define PRIVACY_TEMPLATE_LOW            5u
#define PRIVACY_TEMPLATE_CUSTOM         100u
#define PRIVACY_TEMPLATE_ADVANCED       101u

/* Cookie evaluation return codes */
#define COOKIE_ACTION_ACCEPT            0u
#define COOKIE_ACTION_LEASH             1u
#define COOKIE_ACTION_DOWNGRADE         2u
#define COOKIE_ACTION_REJECT            3u

/* ---- Cache, history, and Schannel constants ---- */

/* shell/cpls/inetcpl/cachecpl.cpp:120-121 */
#define CACHE_SIZE_CAP                  32000u
#define CACHE_SIZE_MIN                  1u

/* shell/cpls/inetcpl/general.cpp:85-88 */
#define MAX_HISTORY_DAYS                999u
#define DEFAULT_DAYS_TO_KEEP            14u

/* public/sdk/inc/schannel.h:439,443,447 */
#define SP_PROT_SSL2_CLIENT             0x00000008u
#define SP_PROT_SSL3_CLIENT             0x00000020u
#define SP_PROT_TLS1_CLIENT             0x00000080u
#define SP_PROT_INETCPL_CLIENT_MASK \
    (SP_PROT_SSL2_CLIENT | SP_PROT_SSL3_CLIENT | SP_PROT_TLS1_CLIENT)

/* ---- URL Security Zone classifier ---- */

WASM_EXPORT uint32_t inetcpl_is_valid_zone(uint32_t zone) {
    return (zone <= URLZONE_UNTRUSTED) ? 1u : 0u;
}

WASM_EXPORT uint32_t inetcpl_is_valid_template(uint32_t level) {
    switch (level) {
        case URLTEMPLATE_LOW:
        case URLTEMPLATE_MEDLOW:
        case URLTEMPLATE_MEDIUM:
        case URLTEMPLATE_HIGH:
        case URLTEMPLATE_CUSTOM:
            return 1u;
        default:
            return 0u;
    }
}

/* Matches shell/cpls/inetcpl/security.cpp:321 SecLevelToSliderPos */
WASM_EXPORT uint32_t inetcpl_sec_level_to_slider(uint32_t level) {
    switch (level) {
        case URLTEMPLATE_LOW:    return 3u;
        case URLTEMPLATE_MEDLOW: return 2u;
        case URLTEMPLATE_MEDIUM: return 1u;
        case URLTEMPLATE_HIGH:   return 0u;
        case URLTEMPLATE_CUSTOM: return 0xFFFFFFFFu;
        default:                 return 0xFFFFFFFEu;
    }
}

/* Matches shell/cpls/inetcpl/security.cpp:340 SliderPosToSecLevel */
WASM_EXPORT uint32_t inetcpl_slider_to_sec_level(uint32_t pos) {
    switch (pos) {
        case 3u: return URLTEMPLATE_LOW;
        case 2u: return URLTEMPLATE_MEDLOW;
        case 1u: return URLTEMPLATE_MEDIUM;
        case 0u: return URLTEMPLATE_HIGH;
        default: return URLTEMPLATE_CUSTOM;
    }
}

/* Matches shell/cpls/inetcpl/security.cpp:357 ZoneIndexToGuiIndex */
WASM_EXPORT uint32_t inetcpl_zone_to_gui_index(uint32_t zone) {
    switch (zone) {
        case URLZONE_INTERNET:  return 0u;
        case URLZONE_INTRANET:  return 1u;
        case URLZONE_TRUSTED:   return 2u;
        case URLZONE_UNTRUSTED: return 3u;
        default:                return 0xFFFFFFFFu;
    }
}

/* Default NT 5.1 URLTEMPLATE level per URLZONE */
WASM_EXPORT uint32_t inetcpl_zone_default_template(uint32_t zone) {
    switch (zone) {
        case URLZONE_LOCAL_MACHINE: return URLTEMPLATE_LOW;
        case URLZONE_INTRANET:      return URLTEMPLATE_MEDLOW;
        case URLZONE_TRUSTED:       return URLTEMPLATE_LOW;
        case URLZONE_INTERNET:      return URLTEMPLATE_MEDIUM;
        case URLZONE_UNTRUSTED:     return URLTEMPLATE_HIGH;
        default:                    return URLTEMPLATE_HIGH;
    }
}

static uint32_t has_byte(const uint8_t *s, uint32_t len, uint8_t ch) {
    uint32_t i;
    for (i = 0u; i < len; i++) {
        if (s[i] == ch) {
            return 1u;
        }
    }
    return 0u;
}

static uint32_t is_loopback_host(const uint8_t *host, uint32_t len) {
    static const uint8_t k_localhost[] = "localhost";
    static const uint8_t k_loopback[] = "127.0.0.1";
    if (ascii_eq_ci(host, len, k_localhost, 9u)) {
        return 1u;
    }
    if (ascii_eq_ci(host, len, k_loopback, 9u)) {
        return 1u;
    }
    if (len >= 4u && host[0] == '1' && host[1] == '2' && host[2] == '7' && host[3] == '.') {
        return 1u;
    }
    return 0u;
}

/*
 * Classify a URL string into a URLZONE_* constant.
 * Handles file://, drive paths (C:\...), UNC paths (\\server\...),
 * loopback, single-label intranet hosts, and standard internet URLs.
 */
WASM_EXPORT uint32_t inetcpl_classify_zone(const uint8_t *url, uint32_t len,
                                           uint32_t intranet_flags) {
    static const uint8_t k_file[] = "file";
    static const uint8_t k_about[] = "about";
    static const uint8_t k_http[] = "http";
    static const uint8_t k_https[] = "https";
    static const uint8_t k_ftp[] = "ftp";
    uint32_t start = 0u;
    uint32_t end = len;
    uint32_t i;
    uint32_t colon = 0xFFFFFFFFu;
    uint32_t host_start;
    uint32_t host_end;
    uint32_t host_len;

    if (!url || len == 0u) {
        return URLZONE_INTERNET;
    }
    while (start < end && is_space(url[start])) {
        start++;
    }
    while (end > start && is_space(url[end - 1u])) {
        end--;
    }
    if (start >= end) {
        return URLZONE_INTERNET;
    }

    /* Drive-letter local path: e.g. C:\foo or C:/foo */
    if ((end - start) >= 2u && is_alpha(url[start]) && url[start + 1u] == ':') {
        return URLZONE_LOCAL_MACHINE;
    }

    /* UNC path: \\server\share */
    if ((end - start) >= 2u && url[start] == '\\' && url[start + 1u] == '\\') {
        if (intranet_flags & INTRANET_FLAG_INCLUDE_UNC) {
            return URLZONE_INTRANET;
        }
        return URLZONE_LOCAL_MACHINE;
    }

    /* Find scheme separator ':' */
    for (i = start; i < end; i++) {
        uint8_t c = url[i];
        if (c == ':') {
            colon = i;
            break;
        }
        if (c == '/' || c == '\\' || c == '?' || c == '#') {
            break;
        }
    }

    if (colon == 0xFFFFFFFFu) {
        /* No scheme: treat dotless single-label host as intranet if enabled */
        host_start = start;
        host_end = start;
        while (host_end < end && url[host_end] != '/' && url[host_end] != '?' && url[host_end] != '#') {
            host_end++;
        }
        host_len = host_end - host_start;
        if (host_len > 0u && is_loopback_host(url + host_start, host_len)) {
            return (intranet_flags & INTRANET_FLAG_TREAT_LOOPBACK_LOCAL)
                ? URLZONE_LOCAL_MACHINE : URLZONE_INTRANET;
        }
        if ((intranet_flags & INTRANET_FLAG_INCLUDE_LOCAL_NO_DOT) &&
            host_len > 0u && !has_byte(url + host_start, host_len, '.')) {
            return URLZONE_INTRANET;
        }
        return URLZONE_INTERNET;
    }

    {
        const uint8_t *scheme = url + start;
        uint32_t scheme_len = colon - start;

        if (ascii_eq_ci(scheme, scheme_len, k_file, 4u)) {
            uint32_t p = colon + 1u;
            if (p + 1u < end && url[p] == '/' && url[p + 1u] == '/') {
                p += 2u;
                if (p < end && url[p] == '/') {
                    return URLZONE_LOCAL_MACHINE;
                }
                host_start = p;
                host_end = p;
                while (host_end < end && url[host_end] != '/' && url[host_end] != '\\') {
                    host_end++;
                }
                host_len = host_end - host_start;
                if (host_len == 0u || is_loopback_host(url + host_start, host_len)) {
                    return URLZONE_LOCAL_MACHINE;
                }
                if (intranet_flags & INTRANET_FLAG_INCLUDE_UNC) {
                    return URLZONE_INTRANET;
                }
                return URLZONE_INTRANET;
            }
            return URLZONE_LOCAL_MACHINE;
        }

        if (ascii_eq_ci(scheme, scheme_len, k_about, 5u)) {
            return URLZONE_LOCAL_MACHINE;
        }

        if (ascii_eq_ci(scheme, scheme_len, k_http, 4u) ||
            ascii_eq_ci(scheme, scheme_len, k_https, 5u) ||
            ascii_eq_ci(scheme, scheme_len, k_ftp, 3u)) {
            uint32_t p = colon + 1u;
            if (p + 1u < end && url[p] == '/' && url[p + 1u] == '/') {
                p += 2u;
            }
            host_start = p;
            host_end = p;
            while (host_end < end && url[host_end] != '/' && url[host_end] != '?' &&
                   url[host_end] != '#' && url[host_end] != ':') {
                host_end++;
            }
            /* Strip optional userinfo@ */
            for (i = host_start; i < host_end; i++) {
                if (url[i] == '@') {
                    host_start = i + 1u;
                }
            }
            host_len = host_end - host_start;
            if (host_len == 0u) {
                return URLZONE_INTERNET;
            }
            if (is_loopback_host(url + host_start, host_len)) {
                return (intranet_flags & INTRANET_FLAG_TREAT_LOOPBACK_LOCAL)
                    ? URLZONE_LOCAL_MACHINE : URLZONE_INTRANET;
            }
            if ((intranet_flags & INTRANET_FLAG_INCLUDE_LOCAL_NO_DOT) &&
                !has_byte(url + host_start, host_len, '.')) {
                return URLZONE_INTRANET;
            }
            return URLZONE_INTERNET;
        }
    }

    return URLZONE_INTERNET;
}

/* ---- URLACTION / URLPOLICY decision helpers ---- */

WASM_EXPORT uint32_t inetcpl_get_policy_permissions(uint32_t policy) {
    return policy & URLPOLICY_MASK_PERMISSIONS;
}

WASM_EXPORT uint32_t inetcpl_set_policy_permissions(uint32_t policy, uint32_t perms) {
    return (policy & ~URLPOLICY_MASK_PERMISSIONS) | (perms & URLPOLICY_MASK_PERMISSIONS);
}

WASM_EXPORT uint32_t inetcpl_is_action_supported(uint32_t action) {
    switch (action) {
        case URLACTION_DOWNLOAD_SIGNED_ACTIVEX:
        case URLACTION_DOWNLOAD_UNSIGNED_ACTIVEX:
        case URLACTION_ACTIVEX_RUN:
        case URLACTION_ACTIVEX_OVERRIDE_OBJECT_SAFETY:
        case URLACTION_SCRIPT_RUN:
        case URLACTION_SCRIPT_JAVA_USE:
        case URLACTION_SCRIPT_SAFE_ACTIVEX:
        case URLACTION_HTML_MIXED_CONTENT:
        case URLACTION_SHELL_FILE_DOWNLOAD:
        case URLACTION_COOKIES:
        case URLACTION_COOKIES_SESSION:
        case URLACTION_COOKIES_THIRD_PARTY:
        case URLACTION_COOKIES_SESSION_THIRD_PARTY:
        case URLACTION_COOKIES_ENABLED:
        case URLACTION_JAVA_PERMISSIONS:
            return 1u;
        default:
            return 0u;
    }
}

/*
 * Evaluate URLPOLICY_* for a given URLTEMPLATE_* and URLACTION_*.
 * Matches XP SP1 default security template matrix.
 */
WASM_EXPORT uint32_t inetcpl_eval_url_action_for_template(uint32_t tmpl, uint32_t action) {
    switch (action) {
        case URLACTION_DOWNLOAD_SIGNED_ACTIVEX:
            switch (tmpl) {
                case URLTEMPLATE_LOW:    return URLPOLICY_ALLOW;
                case URLTEMPLATE_MEDLOW: return URLPOLICY_QUERY;
                case URLTEMPLATE_MEDIUM: return URLPOLICY_QUERY;
                default:                 return URLPOLICY_DISALLOW;
            }
        case URLACTION_DOWNLOAD_UNSIGNED_ACTIVEX:
            switch (tmpl) {
                case URLTEMPLATE_LOW:    return URLPOLICY_QUERY;
                default:                 return URLPOLICY_DISALLOW;
            }
        case URLACTION_ACTIVEX_RUN:
            switch (tmpl) {
                case URLTEMPLATE_LOW:
                case URLTEMPLATE_MEDLOW:
                case URLTEMPLATE_MEDIUM: return URLPOLICY_ALLOW;
                default:                 return URLPOLICY_DISALLOW;
            }
        case URLACTION_ACTIVEX_OVERRIDE_OBJECT_SAFETY:
            switch (tmpl) {
                case URLTEMPLATE_LOW:    return URLPOLICY_QUERY;
                default:                 return URLPOLICY_DISALLOW;
            }
        case URLACTION_SCRIPT_RUN:
        case URLACTION_SCRIPT_SAFE_ACTIVEX:
            switch (tmpl) {
                case URLTEMPLATE_LOW:
                case URLTEMPLATE_MEDLOW:
                case URLTEMPLATE_MEDIUM: return URLPOLICY_ALLOW;
                default:                 return URLPOLICY_DISALLOW;
            }
        case URLACTION_SCRIPT_JAVA_USE:
            switch (tmpl) {
                case URLTEMPLATE_LOW:
                case URLTEMPLATE_MEDLOW:
                case URLTEMPLATE_MEDIUM: return URLPOLICY_ALLOW;
                default:                 return URLPOLICY_DISALLOW;
            }
        case URLACTION_HTML_MIXED_CONTENT:
            switch (tmpl) {
                case URLTEMPLATE_LOW:
                case URLTEMPLATE_MEDLOW: return URLPOLICY_ALLOW;
                case URLTEMPLATE_MEDIUM: return URLPOLICY_QUERY;
                default:                 return URLPOLICY_DISALLOW;
            }
        case URLACTION_SHELL_FILE_DOWNLOAD:
            switch (tmpl) {
                case URLTEMPLATE_LOW:
                case URLTEMPLATE_MEDLOW:
                case URLTEMPLATE_MEDIUM: return URLPOLICY_ALLOW;
                default:                 return URLPOLICY_DISALLOW;
            }
        case URLACTION_COOKIES:
        case URLACTION_COOKIES_SESSION:
        case URLACTION_COOKIES_THIRD_PARTY:
        case URLACTION_COOKIES_SESSION_THIRD_PARTY:
        case URLACTION_COOKIES_ENABLED:
            switch (tmpl) {
                case URLTEMPLATE_LOW:
                case URLTEMPLATE_MEDLOW:
                case URLTEMPLATE_MEDIUM: return URLPOLICY_ALLOW;
                default:                 return URLPOLICY_DISALLOW;
            }
        case URLACTION_JAVA_PERMISSIONS:
            switch (tmpl) {
                case URLTEMPLATE_LOW:    return URLPOLICY_JAVA_LOW;
                case URLTEMPLATE_MEDLOW: return URLPOLICY_JAVA_MEDIUM;
                case URLTEMPLATE_MEDIUM: return URLPOLICY_JAVA_HIGH;
                default:                 return URLPOLICY_JAVA_PROHIBIT;
            }
        default:
            return URLPOLICY_DISALLOW;
    }
}

WASM_EXPORT uint32_t inetcpl_eval_url_action(uint32_t zone, uint32_t action) {
    uint32_t tmpl = inetcpl_zone_default_template(zone);
    return inetcpl_eval_url_action_for_template(tmpl, action);
}

/* ---- Proxy Server & Bypass list matcher (proxysup.cpp) ---- */

static uint32_t validate_host_port_segment(const uint8_t *s, uint32_t len) {
    uint32_t i;
    uint32_t colon = 0xFFFFFFFFu;
    uint32_t host_len;

    if (len == 0u) {
        return 0u;
    }
    for (i = 0u; i < len; i++) {
        if (s[i] == ':') {
            if (colon != 0xFFFFFFFFu) {
                return 0u;
            }
            colon = i;
        }
    }
    host_len = (colon == 0xFFFFFFFFu) ? len : colon;
    if (host_len == 0u) {
        return 0u;
    }
    for (i = 0u; i < host_len; i++) {
        if (!is_host_char(s[i])) {
            return 0u;
        }
    }
    if (colon != 0xFFFFFFFFu) {
        uint32_t port = 0u;
        if (!parse_port_strict(s + colon + 1u, len - colon - 1u, &port)) {
            return 0u;
        }
    }
    return 1u;
}

/*
 * Validate proxy server string.
 * Accepts "host[:port]" or semicolon-separated "scheme=host[:port]".
 */
WASM_EXPORT uint32_t inetcpl_proxy_validate_server(const uint8_t *server, uint32_t len) {
    uint32_t pos = 0u;
    uint32_t valid_count = 0u;

    if (!server || len == 0u) {
        return 0u;
    }

    while (pos < len) {
        uint32_t tok_start;
        uint32_t tok_end;
        uint32_t eq = 0xFFFFFFFFu;
        uint32_t i;

        while (pos < len && (is_space(server[pos]) || server[pos] == ';')) {
            pos++;
        }
        if (pos >= len) {
            break;
        }
        tok_start = pos;
        while (pos < len && server[pos] != ';') {
            pos++;
        }
        tok_end = pos;
        while (tok_end > tok_start && is_space(server[tok_end - 1u])) {
            tok_end--;
        }
        if (tok_end == tok_start) {
            continue;
        }
        for (i = tok_start; i < tok_end; i++) {
            if (server[i] == '=') {
                eq = i;
                break;
            }
        }
        if (eq != 0xFFFFFFFFu) {
            uint32_t s_len = eq - tok_start;
            if (s_len == 0u) {
                return 0u;
            }
            for (i = tok_start; i < eq; i++) {
                if (!is_alpha(server[i]) && !is_digit(server[i])) {
                    return 0u;
                }
            }
            if (!validate_host_port_segment(server + eq + 1u, tok_end - eq - 1u)) {
                return 0u;
            }
        } else {
            if (!validate_host_port_segment(server + tok_start, tok_end - tok_start)) {
                return 0u;
            }
        }
        valid_count++;
    }

    return (valid_count > 0u) ? 1u : 0u;
}

/* Case-insensitive glob matcher supporting '*' wildcard */
static uint32_t wildcard_match_ci(const uint8_t *pat, uint32_t pat_len,
                                  const uint8_t *str, uint32_t str_len) {
    uint32_t pi = 0u;
    uint32_t si = 0u;
    uint32_t star_p = 0xFFFFFFFFu;
    uint32_t star_s = 0u;

    while (si < str_len) {
        if (pi < pat_len && pat[pi] == '*') {
            star_p = pi++;
            star_s = si;
        } else if (pi < pat_len && ascii_lower(pat[pi]) == ascii_lower(str[si])) {
            pi++;
            si++;
        } else if (star_p != 0xFFFFFFFFu) {
            pi = star_p + 1u;
            si = ++star_s;
        } else {
            return 0u;
        }
    }
    while (pi < pat_len && pat[pi] == '*') {
        pi++;
    }
    return (pi == pat_len) ? 1u : 0u;
}

/* Match host against a single bypass token (exact, wildcard, or .suffix) */
static uint32_t match_single_bypass_host(const uint8_t *pat, uint32_t pat_len,
                                         const uint8_t *host, uint32_t host_len) {
    if (pat_len == 0u || host_len == 0u) {
        return 0u;
    }
    if (has_byte(pat, pat_len, '*')) {
        return wildcard_match_ci(pat, pat_len, host, host_len);
    }
    if (ascii_eq_ci(pat, pat_len, host, host_len)) {
        return 1u;
    }
    /* Suffix match when pattern begins with '.' (e.g. .corp.local) */
    if (pat[0] == '.' && host_len > pat_len) {
        uint32_t off = host_len - pat_len;
        if (ascii_eq_ci(pat, pat_len, host + off, pat_len)) {
            return 1u;
        }
    }
    return 0u;
}

WASM_EXPORT uint32_t inetcpl_proxy_bypass_has_local(const uint8_t *bypass, uint32_t len) {
    static const uint8_t k_local[] = "<local>";
    uint32_t pos = 0u;

    if (!bypass || len == 0u) {
        return 0u;
    }
    while (pos < len) {
        uint32_t start;
        uint32_t end;
        while (pos < len && (is_space(bypass[pos]) || bypass[pos] == ';')) {
            pos++;
        }
        start = pos;
        while (pos < len && bypass[pos] != ';') {
            pos++;
        }
        end = pos;
        while (end > start && is_space(bypass[end - 1u])) {
            end--;
        }
        if (ascii_eq_ci(bypass + start, end - start, k_local, 7u)) {
            return 1u;
        }
    }
    return 0u;
}

/*
 * In-place removal of "<local>" entries from a bypass list.
 * Matches shell/cpls/inetcpl/proxysup.cpp:1667 RemoveLocalFromExceptionList.
 * Returns the new byte length.
 */
WASM_EXPORT uint32_t inetcpl_proxy_bypass_strip_local(uint8_t *bypass, uint32_t len) {
    static const uint8_t k_local[] = "<local>";
    uint32_t read_pos = 0u;
    uint32_t write_pos = 0u;

    if (!bypass || len == 0u) {
        return 0u;
    }
    while (read_pos < len) {
        uint32_t start;
        uint32_t end;
        uint32_t tok_len;
        uint32_t i;

        while (read_pos < len && (is_space(bypass[read_pos]) || bypass[read_pos] == ';')) {
            read_pos++;
        }
        start = read_pos;
        while (read_pos < len && bypass[read_pos] != ';') {
            read_pos++;
        }
        end = read_pos;
        while (end > start && is_space(bypass[end - 1u])) {
            end--;
        }
        tok_len = end - start;
        if (tok_len == 0u || ascii_eq_ci(bypass + start, tok_len, k_local, 7u)) {
            continue;
        }
        if (write_pos > 0u) {
            bypass[write_pos++] = ';';
        }
        for (i = 0u; i < tok_len; i++) {
            bypass[write_pos++] = bypass[start + i];
        }
    }
    if (write_pos < len) {
        bypass[write_pos] = 0u;
    }
    return write_pos;
}

/*
 * Match host:port against a semicolon-separated proxy bypass list.
 * Supports:
 *   - "<local>" (matches hostnames containing no '.')
 *   - '*' wildcards (case-insensitive)
 *   - exact host and leading-dot suffix match
 *   - optional :port suffix on rules
 */
WASM_EXPORT uint32_t inetcpl_proxy_bypass_match(const uint8_t *bypass, uint32_t bypass_len,
                                                const uint8_t *host, uint32_t host_len,
                                                uint32_t port) {
    static const uint8_t k_local[] = "<local>";
    uint32_t pos = 0u;

    if (!bypass || bypass_len == 0u || !host || host_len == 0u) {
        return 0u;
    }

    while (pos < bypass_len) {
        uint32_t start;
        uint32_t end;
        uint32_t tok_len;
        uint32_t colon = 0xFFFFFFFFu;
        uint32_t i;

        while (pos < bypass_len && (is_space(bypass[pos]) || bypass[pos] == ';')) {
            pos++;
        }
        start = pos;
        while (pos < bypass_len && bypass[pos] != ';') {
            pos++;
        }
        end = pos;
        while (end > start && is_space(bypass[end - 1u])) {
            end--;
        }
        tok_len = end - start;
        if (tok_len == 0u) {
            continue;
        }

        if (ascii_eq_ci(bypass + start, tok_len, k_local, 7u)) {
            if (!has_byte(host, host_len, '.')) {
                return 1u;
            }
            continue;
        }

        for (i = start; i < end; i++) {
            if (bypass[i] == ':') {
                colon = i;
                break;
            }
        }
        if (colon != 0xFFFFFFFFu) {
            uint32_t rule_port = 0u;
            if (!parse_port_strict(bypass + colon + 1u, end - colon - 1u, &rule_port)) {
                continue;
            }
            if (port != 0u && rule_port != port) {
                continue;
            }
            if (port == 0u) {
                continue;
            }
            if (match_single_bypass_host(bypass + start, colon - start, host, host_len)) {
                return 1u;
            }
        } else {
            if (match_single_bypass_host(bypass + start, tok_len, host, host_len)) {
                return 1u;
            }
        }
    }

    return 0u;
}

/* ---- Privacy / Cookie P3P compact policy slider validator ---- */

WASM_EXPORT uint32_t inetcpl_privacy_is_valid_slider(uint32_t level) {
    return (level < PRIVACY_LEVELS) ? 1u : 0u;
}

WASM_EXPORT uint32_t inetcpl_privacy_slider_to_template(uint32_t slider_pos) {
    if (slider_pos < PRIVACY_LEVELS) {
        return slider_pos;
    }
    return PRIVACY_TEMPLATE_CUSTOM;
}

WASM_EXPORT uint32_t inetcpl_privacy_template_to_slider(uint32_t tmpl) {
    if (tmpl < PRIVACY_LEVELS) {
        return tmpl;
    }
    return SLIDER_LEVEL_CUSTOM;
}

/* Matches shell/cpls/inetcpl/privacy.cpp:1285 OnPrivacyInit */
WASM_EXPORT uint32_t inetcpl_privacy_combine_templates(uint32_t first_party,
                                                       uint32_t third_party) {
    if (first_party == third_party && first_party != PRIVACY_TEMPLATE_CUSTOM) {
        if (first_party == PRIVACY_TEMPLATE_ADVANCED) {
            return SLIDER_LEVEL_CUSTOM;
        }
        return first_party;
    }
    return SLIDER_LEVEL_CUSTOM;
}

static uint32_t p3p_token_is(const uint8_t *tok, uint32_t len, const char *lit) {
    uint32_t i;
    for (i = 0u; lit[i] != 0; i++) {
        if (i >= len || ascii_lower(tok[i]) != ascii_lower((uint8_t)lit[i])) {
            return 0u;
        }
    }
    return (i == len) ? 1u : 0u;
}

/*
 * Evaluate a cookie against NT 5.1 privacy slider level (0..5) and optional
 * P3P compact policy tokens (e.g. "NOI DSP COR CURa ADMa DEVa TAIa").
 * Returns COOKIE_ACTION_ACCEPT (0), LEASH (1), DOWNGRADE (2), or REJECT (3).
 */
WASM_EXPORT uint32_t inetcpl_privacy_eval_p3p_cookie(uint32_t level,
                                                     uint32_t is_third_party,
                                                     uint32_t has_compact_policy,
                                                     const uint8_t *policy,
                                                     uint32_t policy_len) {
    uint32_t has_noi = 0u;
    uint32_t has_sensitive = 0u;
    uint32_t has_optout = 0u;
    uint32_t pos = 0u;

    if (level == PRIVACY_TEMPLATE_NO_COOKIES) {
        return COOKIE_ACTION_REJECT;
    }
    if (level == PRIVACY_TEMPLATE_LOW) {
        return COOKIE_ACTION_ACCEPT;
    }

    if (has_compact_policy && policy && policy_len > 0u) {
        while (pos < policy_len) {
            uint32_t start;
            uint32_t end;
            uint32_t tlen;

            while (pos < policy_len && is_space(policy[pos])) {
                pos++;
            }
            start = pos;
            while (pos < policy_len && !is_space(policy[pos])) {
                pos++;
            }
            end = pos;
            tlen = end - start;
            if (tlen < 3u) {
                continue;
            }
            if (p3p_token_is(policy + start, tlen, "NOI") ||
                p3p_token_is(policy + start, tlen, "NON")) {
                has_noi = 1u;
            } else if (p3p_token_is(policy + start, tlen, "CURo") ||
                       p3p_token_is(policy + start, tlen, "ADMo") ||
                       p3p_token_is(policy + start, tlen, "DEVo") ||
                       p3p_token_is(policy + start, tlen, "TAIo") ||
                       p3p_token_is(policy + start, tlen, "PSAo") ||
                       p3p_token_is(policy + start, tlen, "PSDo") ||
                       p3p_token_is(policy + start, tlen, "OTPo") ||
                       p3p_token_is(policy + start, tlen, "OTRo") ||
                       p3p_token_is(policy + start, tlen, "OTCo")) {
                has_optout = 1u;
            } else if (p3p_token_is(policy + start, tlen, "FIN") ||
                       p3p_token_is(policy + start, tlen, "HEA") ||
                       p3p_token_is(policy + start, tlen, "IND") ||
                       p3p_token_is(policy + start, tlen, "LOC") ||
                       p3p_token_is(policy + start, tlen, "CON")) {
                has_sensitive = 1u;
            }
        }
    }

    switch (level) {
        case PRIVACY_TEMPLATE_HIGH:
            if (!has_compact_policy) {
                return COOKIE_ACTION_REJECT;
            }
            if (has_sensitive || has_optout) {
                return COOKIE_ACTION_REJECT;
            }
            return has_noi ? COOKIE_ACTION_ACCEPT : COOKIE_ACTION_DOWNGRADE;

        case PRIVACY_TEMPLATE_MEDIUM_HIGH:
            if (is_third_party) {
                if (!has_compact_policy) {
                    return COOKIE_ACTION_REJECT;
                }
                if (has_sensitive || has_optout) {
                    return COOKIE_ACTION_REJECT;
                }
                return COOKIE_ACTION_ACCEPT;
            }
            if (!has_compact_policy) {
                return COOKIE_ACTION_ACCEPT;
            }
            if (has_sensitive || has_optout) {
                return COOKIE_ACTION_DOWNGRADE;
            }
            return COOKIE_ACTION_ACCEPT;

        case PRIVACY_TEMPLATE_MEDIUM:
            if (is_third_party) {
                if (!has_compact_policy) {
                    return COOKIE_ACTION_REJECT;
                }
                if (has_sensitive || has_optout) {
                    return COOKIE_ACTION_REJECT;
                }
                return COOKIE_ACTION_ACCEPT;
            }
            if (has_compact_policy && (has_sensitive || has_optout)) {
                return COOKIE_ACTION_LEASH;
            }
            return COOKIE_ACTION_ACCEPT;

        case PRIVACY_TEMPLATE_MEDIUM_LOW:
            if (is_third_party && !has_compact_policy) {
                return COOKIE_ACTION_REJECT;
            }
            if (is_third_party && has_optout) {
                return COOKIE_ACTION_DOWNGRADE;
            }
            return COOKIE_ACTION_ACCEPT;

        default:
            return COOKIE_ACTION_REJECT;
    }
}

/* ---- Cache size / history days / TLS-SSL protocol validators ---- */

WASM_EXPORT uint32_t inetcpl_validate_cache_mb(uint32_t mb, uint32_t disk_total_mb) {
    uint32_t cap = CACHE_SIZE_CAP;
    if (disk_total_mb > 0u && disk_total_mb < cap) {
        cap = disk_total_mb;
    }
    if (mb < CACHE_SIZE_MIN) {
        return CACHE_SIZE_MIN;
    }
    if (mb > cap) {
        return cap;
    }
    return mb;
}

WASM_EXPORT uint32_t inetcpl_is_valid_cache_mb(uint32_t mb, uint32_t disk_total_mb) {
    uint32_t cap = CACHE_SIZE_CAP;
    if (disk_total_mb > 0u && disk_total_mb < cap) {
        cap = disk_total_mb;
    }
    return (mb >= CACHE_SIZE_MIN && mb <= cap) ? 1u : 0u;
}

/* Overflow-safe 32-bit percent-to-MB conversion matching cachecpl.cpp:150 */
WASM_EXPORT uint32_t inetcpl_cache_percent_to_mb(uint32_t percent, uint32_t disk_total_mb) {
    uint32_t q;
    uint32_t r;
    uint32_t mb;
    if (disk_total_mb == 0u) {
        return CACHE_SIZE_MIN;
    }
    if (percent > 100u) {
        percent = 100u;
    }
    q = disk_total_mb / 100u;
    r = disk_total_mb % 100u;
    mb = q * percent + (r * percent) / 100u;
    return inetcpl_validate_cache_mb(mb, disk_total_mb);
}

WASM_EXPORT uint32_t inetcpl_default_history_days(void) {
    return DEFAULT_DAYS_TO_KEEP;
}

WASM_EXPORT uint32_t inetcpl_validate_history_days(uint32_t days) {
    if (days > MAX_HISTORY_DAYS) {
        return MAX_HISTORY_DAYS;
    }
    return days;
}

WASM_EXPORT uint32_t inetcpl_is_valid_history_days(uint32_t days) {
    return (days <= MAX_HISTORY_DAYS) ? 1u : 0u;
}

/* Validate and mask SecureProtocols to XP SP1 client SSL2/SSL3/TLS1 bits */
WASM_EXPORT uint32_t inetcpl_validate_secure_protocols(uint32_t mask) {
    return mask & SP_PROT_INETCPL_CLIENT_MASK;
}

WASM_EXPORT uint32_t inetcpl_is_valid_secure_protocols(uint32_t mask) {
    if (mask == 0u) {
        return 0u;
    }
    return ((mask & ~SP_PROT_INETCPL_CLIENT_MASK) == 0u) ? 1u : 0u;
}

WASM_EXPORT uint32_t inetcpl_default_secure_protocols(void) {
    return (SP_PROT_SSL3_CLIENT | SP_PROT_TLS1_CLIENT);
}
