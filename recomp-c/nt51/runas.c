/*
 * Standalone freestanding C -> WASM port of Windows NT 5.1 runas.exe
 * command-line parser, compatibility validator, credential flag builder,
 * and username splitter.
 *
 * Source references:
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/runas/runas.cpp
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/runas/rmtcred.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/base/fs/utils/runas/stringid.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/wincred.h
 *   /home/dev/src/NT5.1/Source/XPSP1/NT/public/sdk/inc/winsafer.h
 */

#include <stdint.h>

#ifdef __wasm__
#define RUNAS_EXPORT __attribute__((used, visibility("default")))
#else
#define RUNAS_EXPORT
#endif

/* Process exit codes (runas.cpp) */
#define RUNAS_EXIT_SUCCEEDED 0u
#define RUNAS_EXIT_FAILED    1u

/* Logon flags for CreateProcessWithLogonW (runas.cpp) */
#define LOGON_WITH_PROFILE        0x00000001u
#define LOGON_NETCREDENTIALS_ONLY 0x00000002u

/* Process creation flag set when /env is specified (runas.cpp) */
#define CREATE_UNICODE_ENVIRONMENT 0x00000400u

/* Credential flags (runas.cpp) */
#define RUNAS_USE_SMARTCARD  0x00000001u
#define RUNAS_USE_SAVEDCREDS 0x00000002u
#define RUNAS_SAVE_CREDS     0x00000004u

/* Username length limits (wincred.h) */
#define CRED_MAX_USERNAME_LENGTH   (256u + 1u + 256u) /* 513 */
#define CREDUI_MAX_USERNAME_LENGTH CRED_MAX_USERNAME_LENGTH
#define MAX_PATH_CHARS             260u

/* CredUI command-line flags (wincred.h / GetCredentials in runas.cpp) */
#define CREDUI_FLAGS_DO_NOT_PERSIST              0x00002u
#define CREDUI_FLAGS_EXCLUDE_CERTIFICATES        0x00008u
#define CREDUI_FLAGS_REQUIRE_SMARTCARD           0x00100u
#define CREDUI_FLAGS_VALIDATE_USERNAME           0x00400u
#define CREDUI_FLAGS_PERSIST                     0x01000u
#define CREDUI_FLAGS_EXPECT_CONFIRMATION         0x20000u
#define CREDUI_FLAGS_USERNAME_TARGET_CREDENTIALS 0x80000u

/* SAFER authorization level IDs (winsafer.h / CreateProcessRestricted in runas.cpp) */
#define SAFER_LEVELID_DISALLOWED   0x00000u
#define SAFER_LEVELID_UNTRUSTED    0x01000u
#define SAFER_LEVELID_CONSTRAINED  0x10000u
#define SAFER_LEVELID_NORMALUSER   0x20000u
#define SAFER_LEVELID_FULLYTRUSTED 0x40000u
#define SAFER_LEVELID_INVALID      0xFFFFFFFFu

/* String resource IDs (stringid.h) */
#define RUNASP_STRING_ERROR_PASSWORD 7104u
#define RUNASP_STRING_ERROR_USERNAME 7105u
#define RUNASP_STRING_TRUSTLEVELS    7204u
#define RUNASP_STRING_SMARTCARDUSER  7205u

/* Argument IDs for command line parsing (enum ArgId in runas.cpp) */
#define AI_ENV             0u
#define AI_NETONLY         1u
#define AI_NOPROFILE       2u
#define AI_PROFILE         3u
#define AI_TRUSTLEVEL      4u
#define AI_USER            5u
#define AI_SMARTCARD       6u
#define AI_SHOWTRUSTLEVELS 7u
#define AI_SAVECRED        8u
#define AI_COUNT           9u

/* Error / diagnostic codes returned by this parser */
#define RUNAS_ERR_NONE            0u
#define RUNAS_ERR_HELP            1u
#define RUNAS_ERR_ARG_CONFLICT    2u
#define RUNAS_ERR_MISSING_COLON   3u
#define RUNAS_ERR_INVALID_SWITCH  4u
#define RUNAS_ERR_POSITIONAL_POS  5u
#define RUNAS_ERR_MISSING_APP     6u
#define RUNAS_ERR_MISSING_CRED    7u
#define RUNAS_ERR_USERNAME_LONG   8u
#define RUNAS_ERR_USERNAME_SYNTAX 9u
#define RUNAS_ERR_TRUST_UNKNOWN   10u
#define RUNAS_ERR_TRUST_LONG      11u
#define RUNAS_ERR_TOO_MANY_ARGS   12u
#define RUNAS_ERR_EMPTY_INPUT     13u

/* Parsed username format codes */
#define RUNAS_USERFMT_NONE      0u
#define RUNAS_USERFMT_INVALID   1u
#define RUNAS_USERFMT_RELATIVE  2u /* user */
#define RUNAS_USERFMT_DOWNLEVEL 3u /* DOMAIN\user */
#define RUNAS_USERFMT_UPN       4u /* user@domain */

/* Static buffer capacities (kept static to stay well inside 64 KiB wasm stack) */
#define RUNAS_INPUT_CAP   1024u
#define RUNAS_MAX_TOKENS  16u
#define RUNAS_TOKEN_CAP   516u

/*
 * Exact rgArgCompat[9][9] matrix from base/fs/utils/runas/runas.cpp.
 * Entry [a][b] is 1 if ArgId a and ArgId b may appear together, 0 otherwise.
 */
static const uint8_t g_arg_compat[AI_COUNT][AI_COUNT] = {
    /* ENV  NETONLY NOPROF PROF  TRUST USER  SMART SHOW  SAVE */
    {  0u,  1u,     1u,    1u,   0u,   1u,   1u,   0u,   1u }, /* AI_ENV */
    {  1u,  0u,     1u,    0u,   0u,   1u,   1u,   0u,   1u }, /* AI_NETONLY */
    {  1u,  1u,     0u,    0u,   0u,   1u,   1u,   0u,   1u }, /* AI_NOPROFILE */
    {  1u,  0u,     0u,    0u,   0u,   1u,   1u,   0u,   1u }, /* AI_PROFILE */
    {  0u,  0u,     0u,    0u,   0u,   0u,   0u,   0u,   0u }, /* AI_TRUSTLEVEL */
    {  1u,  1u,     1u,    1u,   0u,   0u,   1u,   0u,   1u }, /* AI_USER */
    {  1u,  1u,     1u,    1u,   0u,   1u,   0u,   0u,   1u }, /* AI_SMARTCARD */
    {  0u,  0u,     0u,    0u,   0u,   0u,   0u,   0u,   0u }, /* AI_SHOWTRUSTLEVELS */
    {  1u,  1u,     1u,    1u,   0u,   1u,   1u,   0u,   0u }  /* AI_SAVECRED */
};

/* Static linear-memory buffers */
static uint8_t  g_input[RUNAS_INPUT_CAP];
static uint8_t  g_tokens[RUNAS_MAX_TOKENS][RUNAS_TOKEN_CAP];
static uint32_t g_token_lens[RUNAS_MAX_TOKENS];
static uint32_t g_token_count;

static uint8_t  g_user[CREDUI_MAX_USERNAME_LENGTH];
static uint32_t g_user_len;
static uint8_t  g_domain[MAX_PATH_CHARS];
static uint32_t g_domain_len;
static uint8_t  g_app[RUNAS_TOKEN_CAP];
static uint32_t g_app_len;
static uint8_t  g_trust_name[MAX_PATH_CHARS];
static uint32_t g_trust_name_len;

/* Parsed switch history matching rgdwArgs[ARRAYSIZE(rgArgCompat)] */
static uint32_t g_args[AI_COUNT];
static uint32_t g_arg_count;

/* Current parse outcome */
static uint32_t g_exit_code;
static uint32_t g_error_code;
static uint32_t g_logon_flags;
static uint32_t g_cred_flags;
static uint32_t g_credui_flags;
static uint32_t g_create_flags;
static uint32_t g_authz_level;
static uint32_t g_user_format;
static uint32_t g_conflict_a;
static uint32_t g_conflict_b;

/* Parsed boolean flags */
static uint32_t g_flag_env;
static uint32_t g_flag_netonly;
static uint32_t g_flag_noprofile;
static uint32_t g_flag_profile;
static uint32_t g_flag_savecred;
static uint32_t g_flag_smartcard;
static uint32_t g_flag_restricted;
static uint32_t g_flag_showtrustlevels;
static uint32_t g_flag_has_user;
static uint32_t g_flag_has_app;

/* Cumulative statistics */
static uint32_t g_stat_parses;
static uint32_t g_stat_ok;
static uint32_t g_stat_failed;
static uint32_t g_stat_conflicts;
static uint32_t g_stat_user_validations;
static uint32_t g_stat_trust_lookups;
static uint32_t g_stat_showtrust;

/* Freestanding byte helpers (avoid compiler-emitted memset/memcpy) */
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

static uint8_t to_lower(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32u);
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1u : 0u;
}

static uint32_t eq_ascii_ci(const uint8_t *a, uint32_t alen, const char *b) {
    uint32_t i = 0u;
    while (i < alen && b[i] != '\0') {
        if (to_lower(a[i]) != to_lower((uint8_t)b[i])) {
            return 0u;
        }
        i++;
    }
    return (i == alen && b[i] == '\0') ? 1u : 0u;
}

static uint32_t parse_hex_u32(const uint8_t *s, uint32_t len, uint32_t *out) {
    uint32_t i = 0u;
    uint32_t val = 0u;
    if (len < 3u || s[0] != (uint8_t)'0' ||
        (s[1] != (uint8_t)'x' && s[1] != (uint8_t)'X')) {
        return 0u;
    }
    for (i = 2u; i < len; i++) {
        uint8_t c = s[i];
        uint32_t d;
        if (c >= (uint8_t)'0' && c <= (uint8_t)'9') {
            d = (uint32_t)(c - (uint8_t)'0');
        } else if (c >= (uint8_t)'a' && c <= (uint8_t)'f') {
            d = (uint32_t)(c - (uint8_t)'a') + 10u;
        } else if (c >= (uint8_t)'A' && c <= (uint8_t)'F') {
            d = (uint32_t)(c - (uint8_t)'A') + 10u;
        } else {
            return 0u;
        }
        val = (val << 4) | d;
    }
    *out = val;
    return 1u;
}

static void reset_parse_state(void) {
    uint32_t i;
    zero_bytes(g_user, CREDUI_MAX_USERNAME_LENGTH);
    zero_bytes(g_domain, MAX_PATH_CHARS);
    zero_bytes(g_app, RUNAS_TOKEN_CAP);
    zero_bytes(g_trust_name, MAX_PATH_CHARS);
    g_user_len = 0u;
    g_domain_len = 0u;
    g_app_len = 0u;
    g_trust_name_len = 0u;
    for (i = 0u; i < AI_COUNT; i++) {
        g_args[i] = 0u;
    }
    g_arg_count = 0u;

    /* Default from WinMain in runas.cpp: Logonflags |= LOGON_WITH_PROFILE */
    g_exit_code = RUNAS_EXIT_FAILED;
    g_error_code = RUNAS_ERR_NONE;
    g_logon_flags = LOGON_WITH_PROFILE;
    g_cred_flags = 0u;
    g_credui_flags = 0u;
    g_create_flags = 0u;
    g_authz_level = SAFER_LEVELID_INVALID;
    g_user_format = RUNAS_USERFMT_NONE;
    g_conflict_a = AI_COUNT;
    g_conflict_b = AI_COUNT;

    g_flag_env = 0u;
    g_flag_netonly = 0u;
    g_flag_noprofile = 0u;
    g_flag_profile = 0u;
    g_flag_savecred = 0u;
    g_flag_smartcard = 0u;
    g_flag_restricted = 0u;
    g_flag_showtrustlevels = 0u;
    g_flag_has_user = 0u;
    g_flag_has_app = 0u;
}

/* Internal _CheckArgCompat matching runas.cpp */
static uint32_t check_and_record_arg(uint32_t ai) {
    uint32_t i;
    if (ai >= AI_COUNT) {
        return 0u;
    }
    for (i = 0u; i < g_arg_count; i++) {
        uint32_t prev = g_args[i];
        if (prev >= AI_COUNT || g_arg_compat[ai][prev] == 0u) {
            g_conflict_a = ai;
            g_conflict_b = prev;
            g_stat_conflicts++;
            return 0u;
        }
    }
    if (g_arg_count >= AI_COUNT) {
        return 0u;
    }
    g_args[g_arg_count] = ai;
    g_arg_count++;
    return 1u;
}

/* Internal trust-level lookup (SAFER level IDs from winsafer.h) */
static uint32_t lookup_trustlevel_internal(const uint8_t *s, uint32_t len) {
    uint32_t hex_id = 0u;
    if (len == 0u) {
        return SAFER_LEVELID_INVALID;
    }
    if (parse_hex_u32(s, len, &hex_id)) {
        if (hex_id == SAFER_LEVELID_DISALLOWED ||
            hex_id == SAFER_LEVELID_UNTRUSTED ||
            hex_id == SAFER_LEVELID_CONSTRAINED ||
            hex_id == SAFER_LEVELID_NORMALUSER ||
            hex_id == SAFER_LEVELID_FULLYTRUSTED) {
            return hex_id;
        }
        return SAFER_LEVELID_INVALID;
    }
    if (eq_ascii_ci(s, len, "unrestricted") || eq_ascii_ci(s, len, "fullytrusted")) {
        return SAFER_LEVELID_FULLYTRUSTED;
    }
    if (eq_ascii_ci(s, len, "basic user") || eq_ascii_ci(s, len, "normaluser")) {
        return SAFER_LEVELID_NORMALUSER;
    }
    if (eq_ascii_ci(s, len, "constrained")) {
        return SAFER_LEVELID_CONSTRAINED;
    }
    if (eq_ascii_ci(s, len, "untrusted")) {
        return SAFER_LEVELID_UNTRUSTED;
    }
    if (eq_ascii_ci(s, len, "disallowed")) {
        return SAFER_LEVELID_DISALLOWED;
    }
    return SAFER_LEVELID_INVALID;
}

/*
 * Internal username validator and splitter matching WinMain in runas.cpp:
 *   - Rejects empty strings or length >= CRED_MAX_USERNAME_LENGTH (513).
 *   - Supports DOMAIN\user (downlevel), user@domain (UPN), or relative user.
 *   - Rejects both '\' and '@', multiple '\' or '@', or empty halves.
 */
static uint32_t validate_and_split_user(const uint8_t *s, uint32_t len) {
    uint32_t i;
    uint32_t bs_count = 0u;
    uint32_t at_count = 0u;
    uint32_t bs_pos = 0u;
    uint32_t at_pos = 0u;

    zero_bytes(g_user, CREDUI_MAX_USERNAME_LENGTH);
    zero_bytes(g_domain, MAX_PATH_CHARS);
    g_user_len = 0u;
    g_domain_len = 0u;

    if (len == 0u || len >= CRED_MAX_USERNAME_LENGTH) {
        return RUNAS_USERFMT_INVALID;
    }

    for (i = 0u; i < len; i++) {
        uint8_t c = s[i];
        if (c == 0u) {
            return RUNAS_USERFMT_INVALID;
        }
        if (c == (uint8_t)'\\') {
            bs_count++;
            bs_pos = i;
        } else if (c == (uint8_t)'@') {
            at_count++;
            at_pos = i;
        }
    }

    if (bs_count > 0u && at_count > 0u) {
        return RUNAS_USERFMT_INVALID;
    }
    if (bs_count > 1u || at_count > 1u) {
        return RUNAS_USERFMT_INVALID;
    }

    if (bs_count == 1u) {
        uint32_t dlen = bs_pos;
        uint32_t ulen = len - bs_pos - 1u;
        if (dlen == 0u || ulen == 0u || dlen >= MAX_PATH_CHARS || ulen >= CREDUI_MAX_USERNAME_LENGTH) {
            return RUNAS_USERFMT_INVALID;
        }
        copy_bytes(g_domain, s, dlen);
        g_domain_len = dlen;
        copy_bytes(g_user, s + bs_pos + 1u, ulen);
        g_user_len = ulen;
        return RUNAS_USERFMT_DOWNLEVEL;
    }

    if (at_count == 1u) {
        uint32_t ulen = at_pos;
        uint32_t dlen = len - at_pos - 1u;
        if (ulen == 0u || dlen == 0u || dlen >= MAX_PATH_CHARS || ulen >= CREDUI_MAX_USERNAME_LENGTH) {
            return RUNAS_USERFMT_INVALID;
        }
        copy_bytes(g_user, s, ulen);
        g_user_len = ulen;
        copy_bytes(g_domain, s + at_pos + 1u, dlen);
        g_domain_len = dlen;
        return RUNAS_USERFMT_UPN;
    }

    copy_bytes(g_user, s, len);
    g_user_len = len;
    return RUNAS_USERFMT_RELATIVE;
}

/* Compute dwCreduiCmdlineFlags matching GetCredentials in runas.cpp */
static uint32_t compute_credui_flags_internal(uint32_t cred_flags) {
    uint32_t flags = CREDUI_FLAGS_USERNAME_TARGET_CREDENTIALS | CREDUI_FLAGS_VALIDATE_USERNAME;
    if ((cred_flags & RUNAS_USE_SMARTCARD) != 0u) {
        flags |= CREDUI_FLAGS_REQUIRE_SMARTCARD;
    } else {
        flags |= CREDUI_FLAGS_EXCLUDE_CERTIFICATES;
    }
    if ((cred_flags & RUNAS_SAVE_CREDS) != 0u) {
        flags |= CREDUI_FLAGS_PERSIST | CREDUI_FLAGS_EXPECT_CONFIRMATION;
    } else {
        flags |= CREDUI_FLAGS_DO_NOT_PERSIST;
    }
    return flags;
}

/* Simple whitespace/quote tokenizer modeling CommandLineToArgvW */
static uint32_t tokenize_input(uint32_t len) {
    uint32_t i = 0u;
    uint32_t t = 0u;
    if (len > RUNAS_INPUT_CAP) {
        len = RUNAS_INPUT_CAP;
    }
    g_token_count = 0u;
    while (i < len) {
        while (i < len && is_space(g_input[i])) {
            i++;
        }
        if (i >= len) {
            break;
        }
        if (t >= RUNAS_MAX_TOKENS) {
            return 0u;
        }
        {
            uint32_t w = 0u;
            uint32_t in_quote = 0u;
            while (i < len) {
                uint8_t c = g_input[i];
                if (c == (uint8_t)'"') {
                    in_quote = (in_quote == 0u) ? 1u : 0u;
                    i++;
                    continue;
                }
                if (in_quote == 0u && is_space(c)) {
                    break;
                }
                if (w < (RUNAS_TOKEN_CAP - 1u)) {
                    g_tokens[t][w] = c;
                    w++;
                }
                i++;
            }
            g_tokens[t][w] = 0u;
            g_token_lens[t] = w;
            t++;
        }
    }
    g_token_count = t;
    return 1u;
}

/* Parse tokens starting at start_idx (1 when argv[0] is included, 0 otherwise) */
static uint32_t parse_tokens(uint32_t start_idx) {
    uint32_t i;
    if (g_token_count <= start_idx) {
        g_error_code = RUNAS_ERR_EMPTY_INPUT;
        g_exit_code = RUNAS_EXIT_FAILED;
        g_stat_failed++;
        return RUNAS_EXIT_FAILED;
    }

    for (i = start_idx; i < g_token_count; i++) {
        const uint8_t *tok = g_tokens[i];
        uint32_t tlen = g_token_lens[i];
        if (tlen == 0u) {
            continue;
        }
        if (tok[0] != (uint8_t)'/') {
            if (i == (g_token_count - 1u)) {
                uint32_t copy_len = tlen;
                if (copy_len >= RUNAS_TOKEN_CAP) {
                    copy_len = RUNAS_TOKEN_CAP - 1u;
                }
                copy_bytes(g_app, tok, copy_len);
                g_app_len = copy_len;
                g_flag_has_app = 1u;
                break;
            }
            g_error_code = RUNAS_ERR_POSITIONAL_POS;
            g_exit_code = RUNAS_EXIT_FAILED;
            g_stat_failed++;
            return RUNAS_EXIT_FAILED;
        }

        if (tlen < 2u) {
            g_error_code = RUNAS_ERR_INVALID_SWITCH;
            g_exit_code = RUNAS_EXIT_FAILED;
            g_stat_failed++;
            return RUNAS_EXIT_FAILED;
        }

        switch (to_lower(tok[1])) {
            case 'p': /* /profile */
                if (!check_and_record_arg(AI_PROFILE)) {
                    g_error_code = RUNAS_ERR_ARG_CONFLICT;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                g_flag_profile = 1u;
                break;

            case 'e': /* /env */
                if (!check_and_record_arg(AI_ENV)) {
                    g_error_code = RUNAS_ERR_ARG_CONFLICT;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                g_flag_env = 1u;
                g_create_flags |= CREATE_UNICODE_ENVIRONMENT;
                break;

            case 'n': /* /netonly or /noprofile */
                if (tlen < 3u) {
                    g_error_code = RUNAS_ERR_INVALID_SWITCH;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                switch (to_lower(tok[2])) {
                    case 'e': /* /netonly */
                        if (!check_and_record_arg(AI_NETONLY)) {
                            g_error_code = RUNAS_ERR_ARG_CONFLICT;
                            g_exit_code = RUNAS_EXIT_FAILED;
                            g_stat_failed++;
                            return RUNAS_EXIT_FAILED;
                        }
                        g_flag_netonly = 1u;
                        g_logon_flags |= LOGON_NETCREDENTIALS_ONLY;
                        g_logon_flags &= ~LOGON_WITH_PROFILE;
                        break;
                    case 'o': /* /noprofile */
                        if (!check_and_record_arg(AI_NOPROFILE)) {
                            g_error_code = RUNAS_ERR_ARG_CONFLICT;
                            g_exit_code = RUNAS_EXIT_FAILED;
                            g_stat_failed++;
                            return RUNAS_EXIT_FAILED;
                        }
                        g_flag_noprofile = 1u;
                        g_logon_flags &= ~LOGON_WITH_PROFILE;
                        break;
                    default:
                        g_error_code = RUNAS_ERR_INVALID_SWITCH;
                        g_exit_code = RUNAS_EXIT_FAILED;
                        g_stat_failed++;
                        return RUNAS_EXIT_FAILED;
                }
                break;

            case 's': /* /savecred, /smartcard, /showtrustlevels */
                if (tlen < 3u) {
                    g_error_code = RUNAS_ERR_INVALID_SWITCH;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                switch (to_lower(tok[2])) {
                    case 'a': /* /savecred */
                        if (!check_and_record_arg(AI_SAVECRED)) {
                            g_error_code = RUNAS_ERR_ARG_CONFLICT;
                            g_exit_code = RUNAS_EXIT_FAILED;
                            g_stat_failed++;
                            return RUNAS_EXIT_FAILED;
                        }
                        g_flag_savecred = 1u;
                        g_cred_flags |= RUNAS_USE_SAVEDCREDS;
                        break;
                    case 'm': /* /smartcard */
                        if (!check_and_record_arg(AI_SMARTCARD)) {
                            g_error_code = RUNAS_ERR_ARG_CONFLICT;
                            g_exit_code = RUNAS_EXIT_FAILED;
                            g_stat_failed++;
                            return RUNAS_EXIT_FAILED;
                        }
                        g_flag_smartcard = 1u;
                        g_cred_flags |= RUNAS_USE_SMARTCARD;
                        break;
                    case 'h': /* /showtrustlevels */
                        if (!check_and_record_arg(AI_SHOWTRUSTLEVELS)) {
                            g_error_code = RUNAS_ERR_ARG_CONFLICT;
                            g_exit_code = RUNAS_EXIT_FAILED;
                            g_stat_failed++;
                            return RUNAS_EXIT_FAILED;
                        }
                        g_flag_showtrustlevels = 1u;
                        g_stat_showtrust++;
                        g_exit_code = RUNAS_EXIT_SUCCEEDED;
                        g_error_code = RUNAS_ERR_NONE;
                        g_stat_ok++;
                        return RUNAS_EXIT_SUCCEEDED;
                    default:
                        g_error_code = RUNAS_ERR_INVALID_SWITCH;
                        g_exit_code = RUNAS_EXIT_FAILED;
                        g_stat_failed++;
                        return RUNAS_EXIT_FAILED;
                }
                break;

            case 't': { /* /trustlevel:<level> */
                uint32_t cpos = 2u;
                uint32_t vlen;
                uint32_t lvl;
                if (!check_and_record_arg(AI_TRUSTLEVEL)) {
                    g_error_code = RUNAS_ERR_ARG_CONFLICT;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                while (cpos < tlen && tok[cpos] != (uint8_t)':') {
                    cpos++;
                }
                if (cpos >= tlen) {
                    g_error_code = RUNAS_ERR_MISSING_COLON;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                cpos++;
                vlen = tlen - cpos;
                if (vlen >= MAX_PATH_CHARS) {
                    g_error_code = RUNAS_ERR_TRUST_LONG;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                g_stat_trust_lookups++;
                lvl = lookup_trustlevel_internal(tok + cpos, vlen);
                if (lvl == SAFER_LEVELID_INVALID) {
                    g_error_code = RUNAS_ERR_TRUST_UNKNOWN;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                copy_bytes(g_trust_name, tok + cpos, vlen);
                g_trust_name_len = vlen;
                g_authz_level = lvl;
                g_flag_restricted = 1u;
                break;
            }

            case 'u': { /* /user:<username> */
                uint32_t cpos = 2u;
                uint32_t vlen;
                uint32_t ufmt;
                if (!check_and_record_arg(AI_USER)) {
                    g_error_code = RUNAS_ERR_ARG_CONFLICT;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                while (cpos < tlen && tok[cpos] != (uint8_t)':') {
                    cpos++;
                }
                if (cpos >= tlen) {
                    g_error_code = RUNAS_ERR_MISSING_COLON;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                cpos++;
                vlen = tlen - cpos;
                if (vlen >= CRED_MAX_USERNAME_LENGTH) {
                    g_error_code = RUNAS_ERR_USERNAME_LONG;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                g_stat_user_validations++;
                ufmt = validate_and_split_user(tok + cpos, vlen);
                if (ufmt == RUNAS_USERFMT_INVALID) {
                    g_error_code = RUNAS_ERR_USERNAME_SYNTAX;
                    g_exit_code = RUNAS_EXIT_FAILED;
                    g_stat_failed++;
                    return RUNAS_EXIT_FAILED;
                }
                g_user_format = ufmt;
                g_flag_has_user = 1u;
                break;
            }

            default:
                g_error_code = RUNAS_ERR_INVALID_SWITCH;
                g_exit_code = RUNAS_EXIT_FAILED;
                g_stat_failed++;
                return RUNAS_EXIT_FAILED;
        }
    }

    /* Final requirement from WinMain in runas.cpp */
    if (g_flag_has_app == 0u) {
        g_error_code = RUNAS_ERR_MISSING_APP;
        g_exit_code = RUNAS_EXIT_FAILED;
        g_stat_failed++;
        return RUNAS_EXIT_FAILED;
    }
    if (g_flag_has_user == 0u && g_flag_restricted == 0u &&
        (g_cred_flags & RUNAS_USE_SMARTCARD) == 0u) {
        g_error_code = RUNAS_ERR_MISSING_CRED;
        g_exit_code = RUNAS_EXIT_FAILED;
        g_stat_failed++;
        return RUNAS_EXIT_FAILED;
    }

    if (g_flag_restricted == 0u) {
        g_credui_flags = compute_credui_flags_internal(g_cred_flags);
    }

    g_exit_code = RUNAS_EXIT_SUCCEEDED;
    g_error_code = RUNAS_ERR_NONE;
    g_stat_ok++;
    return RUNAS_EXIT_SUCCEEDED;
}

/* ---- Exported API ---- */

RUNAS_EXPORT uint32_t runas_version(void) {
    return 0x05010100u; /* NT 5.1 SP1 */
}

RUNAS_EXPORT void runas_reset(void) {
    zero_bytes(g_input, RUNAS_INPUT_CAP);
    g_token_count = 0u;
    reset_parse_state();
    g_stat_parses = 0u;
    g_stat_ok = 0u;
    g_stat_failed = 0u;
    g_stat_conflicts = 0u;
    g_stat_user_validations = 0u;
    g_stat_trust_lookups = 0u;
    g_stat_showtrust = 0u;
}

RUNAS_EXPORT uint32_t runas_get_buf_ptr(void) {
    return (uint32_t)(uintptr_t)g_input;
}

RUNAS_EXPORT uint32_t runas_get_buf_cap(void) {
    return RUNAS_INPUT_CAP;
}

RUNAS_EXPORT uint32_t runas_get_user_ptr(void) {
    return (uint32_t)(uintptr_t)g_user;
}

RUNAS_EXPORT uint32_t runas_get_user_len(void) {
    return g_user_len;
}

RUNAS_EXPORT uint32_t runas_get_domain_ptr(void) {
    return (uint32_t)(uintptr_t)g_domain;
}

RUNAS_EXPORT uint32_t runas_get_domain_len(void) {
    return g_domain_len;
}

RUNAS_EXPORT uint32_t runas_get_app_ptr(void) {
    return (uint32_t)(uintptr_t)g_app;
}

RUNAS_EXPORT uint32_t runas_get_app_len(void) {
    return g_app_len;
}

RUNAS_EXPORT uint32_t runas_get_trustlevel_name_ptr(void) {
    return (uint32_t)(uintptr_t)g_trust_name;
}

RUNAS_EXPORT uint32_t runas_get_trustlevel_name_len(void) {
    return g_trust_name_len;
}

RUNAS_EXPORT uint32_t runas_parse_cmdline(uint32_t len) {
    reset_parse_state();
    g_stat_parses++;
    if (!tokenize_input(len)) {
        g_error_code = RUNAS_ERR_TOO_MANY_ARGS;
        g_exit_code = RUNAS_EXIT_FAILED;
        g_stat_failed++;
        return RUNAS_EXIT_FAILED;
    }
    return parse_tokens(1u);
}

RUNAS_EXPORT uint32_t runas_parse_switches(uint32_t len) {
    reset_parse_state();
    g_stat_parses++;
    if (!tokenize_input(len)) {
        g_error_code = RUNAS_ERR_TOO_MANY_ARGS;
        g_exit_code = RUNAS_EXIT_FAILED;
        g_stat_failed++;
        return RUNAS_EXIT_FAILED;
    }
    return parse_tokens(0u);
}

RUNAS_EXPORT uint32_t runas_check_arg_compat(uint32_t ai_a, uint32_t ai_b) {
    if (ai_a >= AI_COUNT || ai_b >= AI_COUNT) {
        return 0u;
    }
    return (uint32_t)g_arg_compat[ai_a][ai_b];
}

RUNAS_EXPORT uint32_t runas_validate_username(uint32_t len) {
    uint32_t n = (len > RUNAS_INPUT_CAP) ? RUNAS_INPUT_CAP : len;
    uint32_t fmt;
    g_stat_user_validations++;
    fmt = validate_and_split_user(g_input, n);
    g_user_format = fmt;
    return fmt;
}

RUNAS_EXPORT uint32_t runas_resolve_trustlevel(uint32_t len) {
    uint32_t n = (len > RUNAS_INPUT_CAP) ? RUNAS_INPUT_CAP : len;
    g_stat_trust_lookups++;
    return lookup_trustlevel_internal(g_input, n);
}

RUNAS_EXPORT uint32_t runas_compute_credui_flags(uint32_t cred_flags) {
    return compute_credui_flags_internal(cred_flags);
}

RUNAS_EXPORT uint32_t runas_get_exit_code(void)    { return g_exit_code; }
RUNAS_EXPORT uint32_t runas_get_error(void)        { return g_error_code; }
RUNAS_EXPORT uint32_t runas_get_logon_flags(void)  { return g_logon_flags; }
RUNAS_EXPORT uint32_t runas_get_cred_flags(void)   { return g_cred_flags; }
RUNAS_EXPORT uint32_t runas_get_credui_flags(void) { return g_credui_flags; }
RUNAS_EXPORT uint32_t runas_get_create_flags(void) { return g_create_flags; }
RUNAS_EXPORT uint32_t runas_get_authz_level(void)  { return g_authz_level; }
RUNAS_EXPORT uint32_t runas_get_user_format(void)  { return g_user_format; }
RUNAS_EXPORT uint32_t runas_get_conflict_a(void)   { return g_conflict_a; }
RUNAS_EXPORT uint32_t runas_get_conflict_b(void)   { return g_conflict_b; }
RUNAS_EXPORT uint32_t runas_get_arg_count(void)    { return g_arg_count; }

RUNAS_EXPORT uint32_t runas_get_arg_id(uint32_t idx) {
    if (idx >= g_arg_count) {
        return 0xFFFFFFFFu;
    }
    return g_args[idx];
}

RUNAS_EXPORT uint32_t runas_get_flag_env(void)             { return g_flag_env; }
RUNAS_EXPORT uint32_t runas_get_flag_netonly(void)         { return g_flag_netonly; }
RUNAS_EXPORT uint32_t runas_get_flag_noprofile(void)       { return g_flag_noprofile; }
RUNAS_EXPORT uint32_t runas_get_flag_profile(void)         { return g_flag_profile; }
RUNAS_EXPORT uint32_t runas_get_flag_savecred(void)        { return g_flag_savecred; }
RUNAS_EXPORT uint32_t runas_get_flag_smartcard(void)       { return g_flag_smartcard; }
RUNAS_EXPORT uint32_t runas_get_flag_restricted(void)      { return g_flag_restricted; }
RUNAS_EXPORT uint32_t runas_get_flag_showtrustlevels(void) { return g_flag_showtrustlevels; }
RUNAS_EXPORT uint32_t runas_get_flag_has_user(void)        { return g_flag_has_user; }
RUNAS_EXPORT uint32_t runas_get_flag_has_app(void)         { return g_flag_has_app; }

RUNAS_EXPORT uint32_t runas_get_stat_parses(void)           { return g_stat_parses; }
RUNAS_EXPORT uint32_t runas_get_stat_ok(void)               { return g_stat_ok; }
RUNAS_EXPORT uint32_t runas_get_stat_failed(void)           { return g_stat_failed; }
RUNAS_EXPORT uint32_t runas_get_stat_conflicts(void)        { return g_stat_conflicts; }
RUNAS_EXPORT uint32_t runas_get_stat_user_validations(void) { return g_stat_user_validations; }
RUNAS_EXPORT uint32_t runas_get_stat_trust_lookups(void)    { return g_stat_trust_lookups; }
RUNAS_EXPORT uint32_t runas_get_stat_showtrust(void)        { return g_stat_showtrust; }
