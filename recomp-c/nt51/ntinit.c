/*
 * NT 5.1 (Windows XP SP1) Kernel Initialization core (base/ntos/init)
 * ported to freestanding C for wasm32-unknown-unknown.
 *
 * Verified source origins under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/ntos/init/init.c:
 *       InitializationPhase progression (0 -> 1 -> 2),
 *       InbvUpdateProgressBar milestone schedule (5, 10, 15, 20, 25, 80, 85, 90, 100),
 *       LoadOptions checks (NOGUIBOOT, SOS, SAFEBOOT:, BOOTLOG, NUMPROC,
 *       PERFMEM, BURNMEMORY, MININT, INRAM),
 *       ExBurnMemory descriptor rules (LoaderFree / LoaderFirmwareTemporary),
 *       NtInitialUserProcessBuffer ("\\SystemRoot\\System32\\smss.exe").
 *   - base/ntos/init/anim.c and base/ntos/init/anim.h:
 *       FADE_GRADES (20), FULL_PALETTE_SIZE (16), MainPalette[16],
 *       COLOR_FADE_TEXT (1), PLT_RBAR_STATE (PLT_UNDEFINED..PLT_COMPLETE),
 *       ROT_BAR_TYPE (RB_UNSPECIFIED, RB_SQUARE_CELLS),
 *       FadePalette / FadePaletteColor linear fade formula,
 *       RotBarInit / RotBarUpdate (AnimBarPos 0..17), FinalizeBootLogo.
 *   - public/sdk/inc/safeboot.h:
 *       SAFEBOOT_MINIMAL (1), SAFEBOOT_NETWORK (2), SAFEBOOT_DSREPAIR (3),
 *       SAFEBOOT_LOAD_OPTION_A ("SAFEBOOT:"),
 *       SAFEBOOT_ALTERNATESHELL_STR_A ("(ALTERNATESHELL)").
 *   - public/internal/base/inc/arc.h:
 *       TYPE_OF_MEMORY (LoaderExceptionBlock=0 .. LoaderHALCachedMemory=26,
 *       LoaderMaximum=27), MEMORY_ALLOCATION_DESCRIPTOR fields.
 *
 * Zero imports, static storage, no stubs, plain ASCII only.
 * All 8-bit exported parameters use uint8_t to avoid wasm32 signext i8.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- Static helpers (no libc / memcpy / memset imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0; i < len; i++) {
        dst[i] = 0;
    }
}

static uint32_t copy_cstr_bounded(uint8_t *dst, uint32_t dst_cap, const uint8_t *src, uint32_t src_len) {
    uint32_t i = 0;
    if (dst_cap == 0) {
        return 0;
    }
    while (i < src_len && i + 1 < dst_cap && src[i] != 0) {
        dst[i] = src[i];
        i++;
    }
    dst[i] = 0;
    return i;
}

static uint8_t ascii_upper(uint8_t c) {
    if (c >= (uint8_t)'a' && c <= (uint8_t)'z') {
        return (uint8_t)(c - ((uint8_t)'a' - (uint8_t)'A'));
    }
    return c;
}

static uint32_t is_space(uint8_t c) {
    return (c == (uint8_t)' ' || c == (uint8_t)'\t' ||
            c == (uint8_t)'\r' || c == (uint8_t)'\n') ? 1U : 0U;
}

static uint32_t is_digit(uint8_t c) {
    return (c >= (uint8_t)'0' && c <= (uint8_t)'9') ? 1U : 0U;
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t eq_ci_prefix(const uint8_t *buf, uint32_t buf_len, uint32_t pos, const char *lit) {
    uint32_t i = 0;
    while (lit[i] != '\0') {
        if (pos + i >= buf_len) {
            return 0U;
        }
        if (ascii_upper(buf[pos + i]) != ascii_upper((uint8_t)lit[i])) {
            return 0U;
        }
        i++;
    }
    return i;
}

static uint32_t is_token_delim(uint8_t c) {
    return (c == 0 || is_space(c) || c == (uint8_t)'/' ||
            c == (uint8_t)'(' || c == (uint8_t)')' ||
            c == (uint8_t)',' || c == (uint8_t)';') ? 1U : 0U;
}

static uint32_t parse_u32_at(const uint8_t *buf, uint32_t buf_len, uint32_t pos, uint32_t *out_len) {
    uint32_t val = 0;
    uint32_t i = 0;
    while (pos + i < buf_len && is_digit(buf[pos + i])) {
        uint32_t d = (uint32_t)(buf[pos + i] - (uint8_t)'0');
        val = val * 10U + d;
        i++;
    }
    if (out_len != NULL) {
        *out_len = i;
    }
    return val;
}

static uint32_t is_value_char(uint8_t c) {
    return (c != 0 && !is_space(c) && c != (uint8_t)'/') ? 1U : 0U;
}

/* ---- Shared static scratch buffer for JS <-> WASM data exchange ---- */

#define NTINIT_SCRATCH_SIZE 4096U
static uint8_t g_scratch[NTINIT_SCRATCH_SIZE];

WASM_EXPORT uint32_t ntinit_scratch_ptr(void) {
    return (uint32_t)(uintptr_t)g_scratch;
}

WASM_EXPORT uint32_t ntinit_scratch_size(void) {
    return NTINIT_SCRATCH_SIZE;
}

/* ---- SafeBoot constants (public/sdk/inc/safeboot.h) ---- */

#define SAFEBOOT_NONE            0U
#define SAFEBOOT_MINIMAL         1U
#define SAFEBOOT_NETWORK         2U
#define SAFEBOOT_DSREPAIR        3U
#define SAFEBOOT_FLAG_ALTSHELL   0x100U

/* ---- LoadOptions flag bits ---- */

#define NTINIT_OPT_SAFEBOOT      (1U << 0)
#define NTINIT_OPT_BOOTLOG       (1U << 1)
#define NTINIT_OPT_NOGUIBOOT     (1U << 2)
#define NTINIT_OPT_SOS           (1U << 3)
#define NTINIT_OPT_BASEVIDEO     (1U << 4)
#define NTINIT_OPT_MAXMEM        (1U << 5)
#define NTINIT_OPT_NUMPROC       (1U << 6)
#define NTINIT_OPT_DEBUG         (1U << 7)
#define NTINIT_OPT_DEBUGPORT     (1U << 8)
#define NTINIT_OPT_BAUDRATE      (1U << 9)
#define NTINIT_OPT_PAE           (1U << 10)
#define NTINIT_OPT_NOPAE         (1U << 11)
#define NTINIT_OPT_EXECUTE       (1U << 12)
#define NTINIT_OPT_NOEXECUTE     (1U << 13)
#define NTINIT_OPT_FASTDETECT    (1U << 14)
#define NTINIT_OPT_NODEBUG       (1U << 15)
#define NTINIT_OPT_CRASHDEBUG    (1U << 16)
#define NTINIT_OPT_ONECPU        (1U << 17)
#define NTINIT_OPT_HAL           (1U << 18)
#define NTINIT_OPT_KERNEL        (1U << 19)
#define NTINIT_OPT_PERFMEM       (1U << 20)
#define NTINIT_OPT_BURNMEMORY    (1U << 21)
#define NTINIT_OPT_MININT        (1U << 22)
#define NTINIT_OPT_INRAM         (1U << 23)
#define NTINIT_OPT_ALTSHELL      (1U << 24)

/* NOEXECUTE= policy codes */
#define NX_UNSPECIFIED           0U
#define NX_OPTIN                 1U
#define NX_OPTOUT                2U
#define NX_ALWAYSON              3U
#define NX_ALWAYSOFF             4U

#define NTINIT_NAME_CAP          64U

static struct {
    uint32_t flags;
    uint32_t safeboot_mode;
    uint32_t safeboot_altshell;
    uint32_t maxmem_mb;
    uint32_t numproc;
    uint32_t baudrate;
    uint32_t nx_policy;
    uint32_t perfmem_mb;
    uint32_t burnmem_mb;
    uint8_t  debug_port[NTINIT_NAME_CAP];
    uint8_t  hal_name[NTINIT_NAME_CAP];
    uint8_t  kernel_name[NTINIT_NAME_CAP];
} g_opts;

static void reset_opts(void) {
    g_opts.flags = 0;
    g_opts.safeboot_mode = SAFEBOOT_NONE;
    g_opts.safeboot_altshell = 0;
    g_opts.maxmem_mb = 0;
    g_opts.numproc = 0;
    g_opts.baudrate = 0;
    g_opts.nx_policy = NX_UNSPECIFIED;
    g_opts.perfmem_mb = 0;
    g_opts.burnmem_mb = 0;
    zero_bytes(g_opts.debug_port, NTINIT_NAME_CAP);
    zero_bytes(g_opts.hal_name, NTINIT_NAME_CAP);
    zero_bytes(g_opts.kernel_name, NTINIT_NAME_CAP);
}

/*
 * SafeBoot classifier matching base/ntos/init/init.c:2079-2111
 * and public/sdk/inc/safeboot.h.
 * Input points to text immediately after "SAFEBOOT:" (or starts with "SAFEBOOT:").
 * Return value packs: low 8 bits = SAFEBOOT_MINIMAL/NETWORK/DSREPAIR/0,
 * bit 8 (0x100) = SAFEBOOT_FLAG_ALTSHELL if "(ALTERNATESHELL)" follows.
 */
WASM_EXPORT uint32_t ntinit_classify_safeboot(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0;
    uint32_t mode = SAFEBOOT_NONE;
    uint32_t altshell = 0;
    uint32_t m;

    if (buf == NULL || len == 0) {
        return 0U;
    }

    while (pos < len && is_space(buf[pos])) {
        pos++;
    }

    if (pos < len && buf[pos] == (uint8_t)'/') {
        pos++;
    }

    m = eq_ci_prefix(buf, len, pos, "SAFEBOOT:");
    if (m != 0) {
        pos += m;
    }

    m = eq_ci_prefix(buf, len, pos, "MINIMAL");
    if (m != 0) {
        mode = SAFEBOOT_MINIMAL;
        pos += m;
    } else {
        m = eq_ci_prefix(buf, len, pos, "NETWORK");
        if (m != 0) {
            mode = SAFEBOOT_NETWORK;
            pos += m;
        } else {
            m = eq_ci_prefix(buf, len, pos, "DSREPAIR");
            if (m != 0) {
                mode = SAFEBOOT_DSREPAIR;
                pos += m;
            }
        }
    }

    if (pos < len && eq_ci_prefix(buf, len, pos, "(ALTERNATESHELL)") != 0) {
        altshell = SAFEBOOT_FLAG_ALTSHELL;
    }

    return mode | altshell;
}

/*
 * Parse NT LoadOptions command line (e.g. "/noexecute=optin /fastdetect /sos").
 * Case-insensitive switch matching per _strupr() usage in base/ntos/init/init.c.
 * Returns the 32-bit bitmask of NTINIT_OPT_* flags.
 */
WASM_EXPORT uint32_t ntinit_parse_load_options(const uint8_t *buf, uint32_t len) {
    uint32_t pos = 0;

    reset_opts();
    if (buf == NULL || len == 0) {
        return 0U;
    }

    while (pos < len && buf[pos] != 0) {
        uint32_t m;
        uint32_t vlen;

        while (pos < len && is_space(buf[pos])) {
            pos++;
        }
        if (pos >= len || buf[pos] == 0) {
            break;
        }
        if (buf[pos] != (uint8_t)'/') {
            pos++;
            continue;
        }
        pos++; /* skip '/' */

        if ((m = eq_ci_prefix(buf, len, pos, "SAFEBOOT:")) != 0) {
            uint32_t start = pos;
            uint32_t sb;
            g_opts.flags |= NTINIT_OPT_SAFEBOOT;
            pos += m;
            while (pos < len && is_value_char(buf[pos])) {
                pos++;
            }
            sb = ntinit_classify_safeboot(buf + start, pos - start);
            g_opts.safeboot_mode = sb & 0xFFU;
            if ((sb & SAFEBOOT_FLAG_ALTSHELL) != 0) {
                g_opts.safeboot_altshell = 1U;
                g_opts.flags |= NTINIT_OPT_ALTSHELL;
            }
        } else if ((m = eq_ci_prefix(buf, len, pos, "BOOTLOG")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_BOOTLOG;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "NOGUIBOOT")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_NOGUIBOOT;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "SOS")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_SOS;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "BASEVIDEO")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_BASEVIDEO;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "MAXMEM=")) != 0) {
            g_opts.flags |= NTINIT_OPT_MAXMEM;
            pos += m;
            g_opts.maxmem_mb = parse_u32_at(buf, len, pos, &vlen);
            pos += vlen;
        } else if ((m = eq_ci_prefix(buf, len, pos, "NUMPROC=")) != 0) {
            g_opts.flags |= NTINIT_OPT_NUMPROC;
            pos += m;
            g_opts.numproc = parse_u32_at(buf, len, pos, &vlen);
            pos += vlen;
        } else if ((m = eq_ci_prefix(buf, len, pos, "DEBUGPORT=")) != 0) {
            uint32_t start;
            g_opts.flags |= NTINIT_OPT_DEBUGPORT;
            pos += m;
            start = pos;
            while (pos < len && is_value_char(buf[pos])) {
                pos++;
            }
            copy_cstr_bounded(g_opts.debug_port, NTINIT_NAME_CAP, buf + start, pos - start);
        } else if ((m = eq_ci_prefix(buf, len, pos, "DEBUG")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_DEBUG;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "BAUDRATE=")) != 0) {
            g_opts.flags |= NTINIT_OPT_BAUDRATE;
            pos += m;
            g_opts.baudrate = parse_u32_at(buf, len, pos, &vlen);
            pos += vlen;
        } else if ((m = eq_ci_prefix(buf, len, pos, "PAE")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_PAE;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "NOPAE")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_NOPAE;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "EXECUTE")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_EXECUTE;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "NOEXECUTE=")) != 0) {
            uint32_t start;
            uint32_t plen;
            g_opts.flags |= NTINIT_OPT_NOEXECUTE;
            pos += m;
            start = pos;
            while (pos < len && is_value_char(buf[pos])) {
                pos++;
            }
            plen = pos - start;
            if (eq_ci_prefix(buf, start + plen, start, "ALWAYSOFF") != 0 && plen == 9U) {
                g_opts.nx_policy = NX_ALWAYSOFF;
            } else if (eq_ci_prefix(buf, start + plen, start, "ALWAYSON") != 0 && plen == 8U) {
                g_opts.nx_policy = NX_ALWAYSON;
            } else if (eq_ci_prefix(buf, start + plen, start, "OPTOUT") != 0 && plen == 6U) {
                g_opts.nx_policy = NX_OPTOUT;
            } else if (eq_ci_prefix(buf, start + plen, start, "OPTIN") != 0 && plen == 5U) {
                g_opts.nx_policy = NX_OPTIN;
            }
        } else if ((m = eq_ci_prefix(buf, len, pos, "FASTDETECT")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_FASTDETECT;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "NODEBUG")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_NODEBUG;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "CRASHDEBUG")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_CRASHDEBUG;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "ONECPU")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_ONECPU;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "HAL=")) != 0) {
            uint32_t start;
            g_opts.flags |= NTINIT_OPT_HAL;
            pos += m;
            start = pos;
            while (pos < len && is_value_char(buf[pos])) {
                pos++;
            }
            copy_cstr_bounded(g_opts.hal_name, NTINIT_NAME_CAP, buf + start, pos - start);
        } else if ((m = eq_ci_prefix(buf, len, pos, "KERNEL=")) != 0) {
            uint32_t start;
            g_opts.flags |= NTINIT_OPT_KERNEL;
            pos += m;
            start = pos;
            while (pos < len && is_value_char(buf[pos])) {
                pos++;
            }
            copy_cstr_bounded(g_opts.kernel_name, NTINIT_NAME_CAP, buf + start, pos - start);
        } else if ((m = eq_ci_prefix(buf, len, pos, "PERFMEM=")) != 0) {
            g_opts.flags |= NTINIT_OPT_PERFMEM;
            pos += m;
            g_opts.perfmem_mb = parse_u32_at(buf, len, pos, &vlen);
            pos += vlen;
        } else if ((m = eq_ci_prefix(buf, len, pos, "BURNMEMORY=")) != 0) {
            g_opts.flags |= NTINIT_OPT_BURNMEMORY;
            pos += m;
            g_opts.burnmem_mb = parse_u32_at(buf, len, pos, &vlen);
            pos += vlen;
        } else if ((m = eq_ci_prefix(buf, len, pos, "MININT")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_MININT;
            pos += m;
        } else if ((m = eq_ci_prefix(buf, len, pos, "INRAM")) != 0 &&
                   (pos + m >= len || is_token_delim(buf[pos + m]))) {
            g_opts.flags |= NTINIT_OPT_INRAM;
            pos += m;
        } else {
            while (pos < len && is_value_char(buf[pos])) {
                pos++;
            }
        }
    }

    return g_opts.flags;
}

WASM_EXPORT uint32_t ntinit_get_option_flags(void) { return g_opts.flags; }
WASM_EXPORT uint32_t ntinit_get_safeboot_mode(void) { return g_opts.safeboot_mode; }
WASM_EXPORT uint32_t ntinit_get_safeboot_altshell(void) { return g_opts.safeboot_altshell; }
WASM_EXPORT uint32_t ntinit_get_maxmem_mb(void) { return g_opts.maxmem_mb; }
WASM_EXPORT uint32_t ntinit_get_numproc(void) { return g_opts.numproc; }
WASM_EXPORT uint32_t ntinit_get_baudrate(void) { return g_opts.baudrate; }
WASM_EXPORT uint32_t ntinit_get_nx_policy(void) { return g_opts.nx_policy; }
WASM_EXPORT uint32_t ntinit_get_perfmem_mb(void) { return g_opts.perfmem_mb; }
WASM_EXPORT uint32_t ntinit_get_burnmem_mb(void) { return g_opts.burnmem_mb; }

WASM_EXPORT uint32_t ntinit_get_debug_port(uint8_t *out, uint32_t cap) {
    return copy_cstr_bounded(out, cap, g_opts.debug_port, cstr_len((const char *)g_opts.debug_port));
}

WASM_EXPORT uint32_t ntinit_get_hal_name(uint8_t *out, uint32_t cap) {
    return copy_cstr_bounded(out, cap, g_opts.hal_name, cstr_len((const char *)g_opts.hal_name));
}

WASM_EXPORT uint32_t ntinit_get_kernel_name(uint8_t *out, uint32_t cap) {
    return copy_cstr_bounded(out, cap, g_opts.kernel_name, cstr_len((const char *)g_opts.kernel_name));
}

/* ---- Initialization phase state machine (base/ntos/init/init.c) ---- */

/*
 * Phases matching ExpInitializeExecutive / Phase1Initialization:
 *   0: Phase 0 (ExpInitializeExecutive, interrupts disabled)
 *   1: Phase 1 (Phase1Initialization, HAL/KD/OB/SE/MM/CM/LPC)
 *   2: Boot Driver Init (I/O manager loading boot-start drivers, ~25%..80%)
 *   3: System Driver Init (system-start drivers, ~80%..90%)
 *   4: SMSS Launch (\\SystemRoot\\System32\\smss.exe, ~90%..100%)
 *   5: Complete (InitializationPhase = 2, MmZeroPageThread, 100%)
 */
#define NTINIT_PHASE_0             0U
#define NTINIT_PHASE_1             1U
#define NTINIT_PHASE_BOOT_DRIVERS  2U
#define NTINIT_PHASE_SYS_DRIVERS   3U
#define NTINIT_PHASE_SMSS_LAUNCH   4U
#define NTINIT_PHASE_COMPLETE      5U

/* InbvUpdateProgressBar milestone bounds from base/ntos/init/init.c */
static const uint32_t g_phase_start_pct[6] = { 0U, 5U, 25U, 80U, 90U, 100U };
static const uint32_t g_phase_end_pct[6]   = { 5U, 25U, 80U, 90U, 100U, 100U };

static uint32_t g_phase = NTINIT_PHASE_0;
static uint32_t g_progress_pct = 0U;
static uint32_t g_nt_init_phase = 0U; /* mirrors InitializationPhase global in init.c */

WASM_EXPORT void ntinit_phase_reset(void) {
    g_phase = NTINIT_PHASE_0;
    g_progress_pct = 0U;
    g_nt_init_phase = 0U;
}

WASM_EXPORT uint32_t ntinit_phase_get(void) {
    return g_phase;
}

WASM_EXPORT uint32_t ntinit_get_nt_phase_number(void) {
    return g_nt_init_phase;
}

WASM_EXPORT uint32_t ntinit_progress_get(void) {
    return g_progress_pct;
}

/*
 * Advance initialization state machine one step forward.
 * Returns the new phase code (NTINIT_PHASE_*).
 */
WASM_EXPORT uint32_t ntinit_phase_advance(void) {
    if (g_phase < NTINIT_PHASE_COMPLETE) {
        g_phase++;
    }
    g_progress_pct = g_phase_start_pct[g_phase];
    if (g_phase == NTINIT_PHASE_0) {
        g_nt_init_phase = 0U;
    } else if (g_phase == NTINIT_PHASE_COMPLETE) {
        g_nt_init_phase = 2U;
    } else {
        g_nt_init_phase = 1U;
    }
    return g_phase;
}

/*
 * Scale sub-step progress (done/total) into the current phase's
 * InbvUpdateProgressBar percentage band.
 */
WASM_EXPORT uint32_t ntinit_phase_scale_progress(uint32_t phase, uint32_t done, uint32_t total) {
    uint32_t lo;
    uint32_t hi;
    uint32_t pct;

    if (phase > NTINIT_PHASE_COMPLETE) {
        phase = NTINIT_PHASE_COMPLETE;
    }
    lo = g_phase_start_pct[phase];
    hi = g_phase_end_pct[phase];
    if (total == 0U || hi <= lo) {
        pct = hi;
    } else {
        if (done > total) {
            done = total;
        }
        pct = lo + ((hi - lo) * done) / total;
    }
    return pct;
}

WASM_EXPORT uint32_t ntinit_phase_set_subprogress(uint32_t done, uint32_t total) {
    g_progress_pct = ntinit_phase_scale_progress(g_phase, done, total);
    return g_progress_pct;
}

/* ---- Boot animation palette fade helper (base/ntos/init/anim.c) ---- */

#define FADE_GRADES       20U
#define FULL_PALETTE_SIZE 16U
#define COLOR_FADE_TEXT   1U

#define PLT_UNDEFINED     0U
#define PLT_START         1U
#define PLT_CYCLE         2U
#define PLT_COMPLETE      3U

/*
 * Exact RGBQUAD MainPalette[16] values from base/ntos/init/anim.c:167-170.
 * Stored as {B, G, R, Reserved} matching Windows RGBQUAD layout.
 */
static const uint8_t g_main_palette[FULL_PALETTE_SIZE][4] = {
    {  0,   0,   0, 0}, { 21,  26,  32, 0}, { 70,  70,  70, 0}, {210,  62,  45, 0},
    {  1, 101,  83, 0}, {  5,  53, 178, 0}, {126, 126, 126, 0}, {  0, 146, 137, 0},
    {252, 127,  94, 0}, { 32, 107, 247, 0}, {255, 166, 141, 0}, {  4, 220, 142, 0},
    { 27, 188, 243, 0}, {188, 188, 188, 0}, {252, 252, 252, 0}, {255, 255, 255, 0}
};

static uint8_t  g_palette_out[FULL_PALETTE_SIZE][4];
static uint32_t g_anim_state = PLT_UNDEFINED;
static uint32_t g_palette_num = 0U;
static uint32_t g_anim_bar_pos = 0U;

WASM_EXPORT void ntinit_anim_init(void) {
    uint32_t i;
    for (i = 0; i < FULL_PALETTE_SIZE; i++) {
        g_palette_out[i][0] = 0;
        g_palette_out[i][1] = 0;
        g_palette_out[i][2] = 0;
        g_palette_out[i][3] = 0;
    }
    g_anim_state = PLT_START;
    g_palette_num = 0U;
    g_anim_bar_pos = 0U;
}

/*
 * FadePalette formula from base/ntos/init/anim.c:225-234.
 * Linearly scales RGB channels by factor / FADE_GRADES (20).
 */
WASM_EXPORT void ntinit_anim_fade_palette(uint8_t factor) {
    uint32_t i;
    uint32_t f = (uint32_t)factor;
    if (f > FADE_GRADES) {
        f = FADE_GRADES;
    }
    for (i = 0; i < FULL_PALETTE_SIZE; i++) {
        g_palette_out[i][0] = (uint8_t)((f * (uint32_t)g_main_palette[i][0]) / FADE_GRADES);
        g_palette_out[i][1] = (uint8_t)((f * (uint32_t)g_main_palette[i][1]) / FADE_GRADES);
        g_palette_out[i][2] = (uint8_t)((f * (uint32_t)g_main_palette[i][2]) / FADE_GRADES);
        g_palette_out[i][3] = 0;
    }
}

WASM_EXPORT void ntinit_anim_fade_color(uint8_t factor, uint8_t color_index) {
    uint32_t f = (uint32_t)factor;
    uint32_t idx = (uint32_t)color_index;
    if (idx >= FULL_PALETTE_SIZE) {
        return;
    }
    if (f > FADE_GRADES) {
        f = FADE_GRADES;
    }
    g_palette_out[idx][0] = (uint8_t)((f * (uint32_t)g_main_palette[idx][0]) / FADE_GRADES);
    g_palette_out[idx][1] = (uint8_t)((f * (uint32_t)g_main_palette[idx][1]) / FADE_GRADES);
    g_palette_out[idx][2] = (uint8_t)((f * (uint32_t)g_main_palette[idx][2]) / FADE_GRADES);
    g_palette_out[idx][3] = 0;
}

/*
 * Step one RGB fade frame matching RotBarUpdate in base/ntos/init/anim.c:262-317.
 * Returns packed state: (g_anim_state << 16) | (g_anim_bar_pos << 8) | g_palette_num.
 */
WASM_EXPORT uint32_t ntinit_anim_step(void) {
    if (g_anim_state == PLT_START) {
        ntinit_anim_fade_palette((uint8_t)g_palette_num);
        ntinit_anim_fade_color(0U, (uint8_t)COLOR_FADE_TEXT);
        g_palette_num++;
        if (g_palette_num >= FADE_GRADES) {
            g_anim_state = PLT_CYCLE;
            g_palette_num = 1U;
        }
    } else if (g_anim_state == PLT_CYCLE) {
        g_anim_bar_pos++;
        if (g_anim_bar_pos > 17U) {
            g_anim_bar_pos = 0U;
        }
    }
    return (g_anim_state << 16) | (g_anim_bar_pos << 8) | (g_palette_num & 0xFFU);
}

WASM_EXPORT void ntinit_anim_finalize(void) {
    ntinit_anim_fade_palette(0U);
    g_anim_state = PLT_COMPLETE;
}

/*
 * Returns packed RGBQUAD color (0x00RRGGBB) for palette entry index 0..15.
 */
WASM_EXPORT uint32_t ntinit_anim_get_rgb(uint8_t color_index) {
    uint32_t idx = (uint32_t)color_index;
    if (idx >= FULL_PALETTE_SIZE) {
        return 0U;
    }
    return ((uint32_t)g_palette_out[idx][2] << 16) |
           ((uint32_t)g_palette_out[idx][1] << 8) |
           ((uint32_t)g_palette_out[idx][0]);
}

/*
 * Pure helper: linear RGB fade step for arbitrary RGB values.
 * step in 0..max_steps; returns packed 0x00RRGGBB.
 */
WASM_EXPORT uint32_t ntinit_rgb_fade_step(
    uint8_t r, uint8_t g, uint8_t b,
    uint32_t step, uint32_t max_steps, uint8_t fade_out
) {
    uint32_t factor;
    uint32_t ro;
    uint32_t go;
    uint32_t bo;

    if (max_steps == 0U) {
        return ((uint32_t)r << 16) | ((uint32_t)g << 8) | (uint32_t)b;
    }
    if (step > max_steps) {
        step = max_steps;
    }
    factor = fade_out ? (max_steps - step) : step;
    ro = ((uint32_t)r * factor) / max_steps;
    go = ((uint32_t)g * factor) / max_steps;
    bo = ((uint32_t)b * factor) / max_steps;
    return (ro << 16) | (go << 8) | bo;
}

/* ---- MEMORY_ALLOCATION_DESCRIPTOR classifier (public/internal/base/inc/arc.h) ---- */

#define LoaderExceptionBlock      0U
#define LoaderSystemBlock         1U
#define LoaderFree                2U
#define LoaderBad                 3U
#define LoaderLoadedProgram       4U
#define LoaderFirmwareTemporary   5U
#define LoaderFirmwarePermanent   6U
#define LoaderOsloaderHeap        7U
#define LoaderOsloaderStack       8U
#define LoaderSystemCode          9U
#define LoaderHalCode             10U
#define LoaderBootDriver          11U
#define LoaderConsoleInDriver     12U
#define LoaderConsoleOutDriver    13U
#define LoaderStartupDpcStack     14U
#define LoaderStartupKernelStack  15U
#define LoaderStartupPanicStack   16U
#define LoaderStartupPcrPage      17U
#define LoaderStartupPdrPage      18U
#define LoaderRegistryData        19U
#define LoaderMemoryData          20U
#define LoaderNlsData             21U
#define LoaderSpecialMemory       22U
#define LoaderBBTMemory           23U
#define LoaderReserve             24U
#define LoaderXIPRom              25U
#define LoaderHALCachedMemory     26U
#define LoaderMaximum             27U

/* Classification buckets returned by ntinit_classify_memory_type */
#define MEMCLASS_INVALID          0U
#define MEMCLASS_USABLE_FREE      1U /* LoaderFree, LoaderFirmwareTemporary, LoaderOsloaderHeap, LoaderOsloaderStack, LoaderLoadedProgram (reclaimable after phase 1) */
#define MEMCLASS_KERNEL_IMAGE     2U /* LoaderSystemCode, LoaderHalCode, LoaderBootDriver, LoaderConsole*, LoaderStartup* */
#define MEMCLASS_RESERVED         3U /* LoaderBad, LoaderFirmwarePermanent, LoaderSpecialMemory, LoaderBBTMemory, LoaderReserve, LoaderXIPRom, LoaderHALCachedMemory */
#define MEMCLASS_BOOT_DATA        4U /* LoaderExceptionBlock, LoaderSystemBlock, LoaderRegistryData, LoaderMemoryData, LoaderNlsData */

WASM_EXPORT uint32_t ntinit_classify_memory_type(uint32_t mem_type) {
    switch (mem_type) {
        case LoaderFree:
        case LoaderFirmwareTemporary:
        case LoaderLoadedProgram:
        case LoaderOsloaderHeap:
        case LoaderOsloaderStack:
            return MEMCLASS_USABLE_FREE;

        case LoaderSystemCode:
        case LoaderHalCode:
        case LoaderBootDriver:
        case LoaderConsoleInDriver:
        case LoaderConsoleOutDriver:
        case LoaderStartupDpcStack:
        case LoaderStartupKernelStack:
        case LoaderStartupPanicStack:
        case LoaderStartupPcrPage:
        case LoaderStartupPdrPage:
            return MEMCLASS_KERNEL_IMAGE;

        case LoaderExceptionBlock:
        case LoaderSystemBlock:
        case LoaderRegistryData:
        case LoaderMemoryData:
        case LoaderNlsData:
            return MEMCLASS_BOOT_DATA;

        case LoaderBad:
        case LoaderFirmwarePermanent:
        case LoaderSpecialMemory:
        case LoaderBBTMemory:
        case LoaderReserve:
        case LoaderXIPRom:
        case LoaderHALCachedMemory:
            return MEMCLASS_RESERVED;

        default:
            return MEMCLASS_INVALID;
    }
}

/*
 * Check if a descriptor memory type is burnable by ExBurnMemory
 * (base/ntos/init/init.c:559-561: LoaderFree || LoaderFirmwareTemporary).
 */
WASM_EXPORT uint32_t ntinit_is_burnable_memory(uint32_t mem_type) {
    return (mem_type == LoaderFree || mem_type == LoaderFirmwareTemporary) ? 1U : 0U;
}

/*
 * Descriptor array layout for ntinit_count_memory_pages:
 * Each entry is 3 uint32_t words (12 bytes):
 *   [0] MemoryType (TYPE_OF_MEMORY)
 *   [1] BasePage
 *   [2] PageCount
 * Returns total usable RAM pages (4 KiB pages) classified as MEMCLASS_USABLE_FREE.
 * Also records total/usable/reserved/kernel/boot_data counts retrievable via getters.
 */
static struct {
    uint32_t total_pages;
    uint32_t usable_pages;
    uint32_t free_pages;
    uint32_t kernel_pages;
    uint32_t boot_data_pages;
    uint32_t reserved_pages;
    uint32_t invalid_entries;
} g_mem_stats;

WASM_EXPORT uint32_t ntinit_count_memory_pages(const uint32_t *descs, uint32_t count) {
    uint32_t i;

    g_mem_stats.total_pages = 0U;
    g_mem_stats.usable_pages = 0U;
    g_mem_stats.free_pages = 0U;
    g_mem_stats.kernel_pages = 0U;
    g_mem_stats.boot_data_pages = 0U;
    g_mem_stats.reserved_pages = 0U;
    g_mem_stats.invalid_entries = 0U;

    if (descs == NULL || count == 0U) {
        return 0U;
    }

    for (i = 0; i < count; i++) {
        uint32_t mem_type = descs[i * 3U + 0U];
        uint32_t page_count = descs[i * 3U + 2U];
        uint32_t cls = ntinit_classify_memory_type(mem_type);

        if (cls == MEMCLASS_INVALID) {
            g_mem_stats.invalid_entries++;
            continue;
        }
        g_mem_stats.total_pages += page_count;
        if (mem_type == LoaderFree) {
            g_mem_stats.free_pages += page_count;
        }
        if (cls == MEMCLASS_USABLE_FREE) {
            g_mem_stats.usable_pages += page_count;
        } else if (cls == MEMCLASS_KERNEL_IMAGE) {
            g_mem_stats.kernel_pages += page_count;
        } else if (cls == MEMCLASS_BOOT_DATA) {
            g_mem_stats.boot_data_pages += page_count;
        } else if (cls == MEMCLASS_RESERVED) {
            g_mem_stats.reserved_pages += page_count;
        }
    }

    return g_mem_stats.usable_pages;
}

WASM_EXPORT uint32_t ntinit_mem_get_total_pages(void) { return g_mem_stats.total_pages; }
WASM_EXPORT uint32_t ntinit_mem_get_usable_pages(void) { return g_mem_stats.usable_pages; }
WASM_EXPORT uint32_t ntinit_mem_get_free_pages(void) { return g_mem_stats.free_pages; }
WASM_EXPORT uint32_t ntinit_mem_get_kernel_pages(void) { return g_mem_stats.kernel_pages; }
WASM_EXPORT uint32_t ntinit_mem_get_boot_data_pages(void) { return g_mem_stats.boot_data_pages; }
WASM_EXPORT uint32_t ntinit_mem_get_reserved_pages(void) { return g_mem_stats.reserved_pages; }
WASM_EXPORT uint32_t ntinit_mem_get_invalid_entries(void) { return g_mem_stats.invalid_entries; }

/*
 * Check whether LOADER_PARAMETER_BLOCK basic header fields are sane for boot.
 * Returns 1 if valid, 0 otherwise.
 */
WASM_EXPORT uint32_t ntinit_validate_loader_block(
    uint32_t has_mem_list,
    uint32_t has_load_order_list,
    uint32_t has_nls_data,
    uint32_t major_ver,
    uint32_t minor_ver
) {
    if (!has_mem_list || !has_load_order_list || !has_nls_data) {
        return 0U;
    }
    if (major_ver != 5U || minor_ver != 1U) {
        return 0U;
    }
    return 1U;
}
