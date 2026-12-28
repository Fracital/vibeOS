/*
 * NT 5.1 (Windows XP SP1) WOW64 (base/wow64) 32-on-64 thunk,
 * CONTEXT32<->CONTEXT64 conversion, PEB32/TEB32 offset validation,
 * registry redirection, filesystem redirection, and handle/pointer
 * conversion helpers.
 *
 * Freestanding C compiled to wasm32-unknown-unknown with zero imports.
 *
 * Source references under /home/dev/src/NT5.1/Source/XPSP1/NT/:
 *   - base/wow64/inc/wow64.h:
 *       CONTEXT32 macros, WOW64_TLS_FILESYSREDIR (8), WOW64_TLS_WOW64INFO (10),
 *       WHNT32_INDEX (0), WHCON_INDEX (1), WHWIN32_INDEX (2), WHBASE_INDEX (3).
 *   - base/wow64/inc/wx86nt.h:
 *       CONTEXT_WX86 (716 bytes), FLOATING_SAVE_AREA_WX86 (112 bytes),
 *       SIZE_OF_80387_REGISTERS (80), MAXIMUM_SUPPORTED_EXTENSION (512),
 *       CONTEXT_i386 (0x00010000), CONTEXT_CONTROL_WX86 (0x00010001),
 *       CONTEXT_INTEGER_WX86 (0x00010002), CONTEXT_SEGMENTS_WX86 (0x00010004),
 *       CONTEXT_FLOATING_POINT_WX86 (0x00010008),
 *       CONTEXT_DEBUG_REGISTERS_WX86 (0x00010010),
 *       CONTEXT_EXTENDED_REGISTERS_WX86 (0x00010020),
 *       CONTEXT_FULL_WX86 (0x00010007),
 *       KGDT_R3_CODE (24), KGDT_R3_DATA (32), KGDT_R3_TEB (56).
 *   - public/internal/base/inc/wow64t.h and public/sdk/inc/pebteb.h:
 *       PEB32 / TEB32 field offsets and WOW64_SYSTEM_DIRECTORY ("syswow64").
 *   - base/wow64/regremap/regmisc.c:
 *       ExemptRedirectedKey[], wcsstrWow6432Node, IsExemptRedirectedKey,
 *       NODE_NAME_32BIT ("Wow6432Node").
 *   - base/wow64/wow64/thnkhlpr.c:
 *       PathRediectExempt[] (\drivers\etc, \spool, \catroot, \catroot2),
 *       RedirectObjectName, Wow64RedirectFileName,
 *       Wow64ThunkSIZE_T64TO32 / Wow64ThunkSIZE_T32TO64.
 *   - base/wow64/inc/thnkhlpr.h:
 *       WOW64_ISPTR, Wow64ThunkSIZE_T* macros.
 *
 * All exported 8-bit parameters use uint8_t (never signed char) to avoid
 * wasm32 signext i8 ABI mismatches. No libc, no memcpy/memset/64-bit mul.
 * All large buffers are static to stay under the 64 KiB wasm32 stack limit.
 */

#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))

/* ---- NTSTATUS codes ---- */

#define NT51_STATUS_SUCCESS                 0x00000000U
#define NT51_STATUS_INVALID_PARAMETER       0xC000000DU
#define NT51_STATUS_BUFFER_TOO_SMALL        0xC0000023U
#define NT51_STATUS_ACCESS_VIOLATION        0xC0000005U
#define NT51_STATUS_DATATYPE_MISALIGNMENT   0x80000002U
#define NT51_STATUS_INTEGER_OVERFLOW        0xC0000095U
#define NT51_STATUS_OBJECT_NAME_INVALID     0xC0000033U

/* ---- WOW64_CONTEXT32 (CONTEXT_WX86) constants (base/wow64/inc/wx86nt.h) ---- */

#define WOW64_CONTEXT_i386                  0x00010000U
#define WOW64_CONTEXT_CONTROL               (WOW64_CONTEXT_i386 | 0x00000001U)
#define WOW64_CONTEXT_INTEGER               (WOW64_CONTEXT_i386 | 0x00000002U)
#define WOW64_CONTEXT_SEGMENTS              (WOW64_CONTEXT_i386 | 0x00000004U)
#define WOW64_CONTEXT_FLOATING_POINT        (WOW64_CONTEXT_i386 | 0x00000008U)
#define WOW64_CONTEXT_DEBUG_REGISTERS       (WOW64_CONTEXT_i386 | 0x00000010U)
#define WOW64_CONTEXT_EXTENDED_REGISTERS    (WOW64_CONTEXT_i386 | 0x00000020U)
#define WOW64_CONTEXT_FULL                  (WOW64_CONTEXT_CONTROL | WOW64_CONTEXT_INTEGER | WOW64_CONTEXT_SEGMENTS)
#define WOW64_CONTEXT_FULLFLOAT             (WOW64_CONTEXT_FULL | WOW64_CONTEXT_FLOATING_POINT | WOW64_CONTEXT_EXTENDED_REGISTERS)
#define WOW64_CONTEXT_ALL                   (WOW64_CONTEXT_FULLFLOAT | WOW64_CONTEXT_DEBUG_REGISTERS)
#define WOW64_CONTEXT_VALID_BITS            0x0000003FU

#define WOW64_CONTEXT32_SIZE                716U  /* 0x2CC */
#define WOW64_FLOATING_SAVE_SIZE            112U  /* 0x070 */
#define WOW64_SIZE_OF_80387_REGISTERS       80U
#define WOW64_MAX_SUPPORTED_EXTENSION       512U

/* WOW64_CONTEXT32 field byte offsets */
#define C32_OFF_CONTEXT_FLAGS               0x000U
#define C32_OFF_DR0                         0x004U
#define C32_OFF_DR1                         0x008U
#define C32_OFF_DR2                         0x00CU
#define C32_OFF_DR3                         0x010U
#define C32_OFF_DR6                         0x014U
#define C32_OFF_DR7                         0x018U
#define C32_OFF_FLOAT_SAVE                  0x01CU
#define C32_OFF_SEG_GS                      0x08CU
#define C32_OFF_SEG_FS                      0x090U
#define C32_OFF_SEG_ES                      0x094U
#define C32_OFF_SEG_DS                      0x098U
#define C32_OFF_EDI                         0x09CU
#define C32_OFF_ESI                         0x0A0U
#define C32_OFF_EBX                         0x0A4U
#define C32_OFF_EDX                         0x0A8U
#define C32_OFF_ECX                         0x0ACU
#define C32_OFF_EAX                         0x0B0U
#define C32_OFF_EBP                         0x0B4U
#define C32_OFF_EIP                         0x0B8U
#define C32_OFF_SEG_CS                      0x0BCU
#define C32_OFF_EFLAGS                      0x0C0U
#define C32_OFF_ESP                         0x0C4U
#define C32_OFF_SEG_SS                      0x0C8U
#define C32_OFF_EXT_REGS                    0x0CCU

/* AMD64 CONTEXT64 constants (winnt.h / ntam64.h) */
#define CONTEXT64_AMD64                     0x00100000U
#define CONTEXT64_CONTROL                   (CONTEXT64_AMD64 | 0x00000001U)
#define CONTEXT64_INTEGER                   (CONTEXT64_AMD64 | 0x00000002U)
#define CONTEXT64_SEGMENTS                  (CONTEXT64_AMD64 | 0x00000004U)
#define CONTEXT64_FLOATING_POINT            (CONTEXT64_AMD64 | 0x00000008U)
#define CONTEXT64_DEBUG_REGISTERS           (CONTEXT64_AMD64 | 0x00000010U)
#define CONTEXT64_FULL                      (CONTEXT64_CONTROL | CONTEXT64_INTEGER | CONTEXT64_FLOATING_POINT)
#define CONTEXT64_SIZE                      1232U /* 0x4D0 */

/* CONTEXT64 field byte offsets */
#define C64_OFF_CONTEXT_FLAGS               0x030U
#define C64_OFF_SEG_CS                      0x038U
#define C64_OFF_SEG_DS                      0x03AU
#define C64_OFF_SEG_ES                      0x03CU
#define C64_OFF_SEG_FS                      0x03EU
#define C64_OFF_SEG_GS                      0x040U
#define C64_OFF_SEG_SS                      0x042U
#define C64_OFF_EFLAGS                      0x044U
#define C64_OFF_DR0                         0x048U
#define C64_OFF_DR1                         0x050U
#define C64_OFF_DR2                         0x058U
#define C64_OFF_DR3                         0x060U
#define C64_OFF_DR6                         0x068U
#define C64_OFF_DR7                         0x070U
#define C64_OFF_RAX                         0x078U
#define C64_OFF_RCX                         0x080U
#define C64_OFF_RDX                         0x088U
#define C64_OFF_RBX                         0x090U
#define C64_OFF_RSP                         0x098U
#define C64_OFF_RBP                         0x0A0U
#define C64_OFF_RSI                         0x0A8U
#define C64_OFF_RDI                         0x0B0U
#define C64_OFF_RIP                         0x0F8U
#define C64_OFF_FLT_SAVE                    0x100U

/* Ring-3 segment selector constants (base/wow64/inc/wx86nt.h) */
#define KGDT_R3_CODE                        0x18U /* 24 */
#define KGDT_R3_DATA                        0x20U /* 32 */
#define KGDT_R3_TEB                         0x38U /* 56 */
#define KGDT64_R3_CMCODE                    0x20U /* 32-bit compat code (0x23) */
#define RPL_MASK                            0x0003U
#define USER_CS_32                          (KGDT_R3_CODE | RPL_MASK) /* 0x1B */
#define USER_DS_32                          (KGDT_R3_DATA | RPL_MASK) /* 0x23 */
#define USER_FS_32                          (KGDT_R3_TEB  | RPL_MASK) /* 0x3B */
#define USER_CS_CM                          (KGDT64_R3_CMCODE | RPL_MASK) /* 0x23 */
#define USER_EFLAGS_RESERVED_MASK           0x00000002U
#define USER_EFLAGS_SYSTEM_MASK             0x00303000U /* IOPL | VM | NT */

/* ---- PEB32 / TEB32 field offsets (wow64t.h / pebteb.h) ---- */

#define PEB32_OFF_INHERITED_ADDR_SPACE      0x00U
#define PEB32_OFF_BEING_DEBUGGED            0x02U
#define PEB32_OFF_MUTANT                    0x04U
#define PEB32_OFF_IMAGE_BASE_ADDRESS        0x08U
#define PEB32_OFF_LDR                       0x0CU
#define PEB32_OFF_PROCESS_PARAMETERS        0x10U
#define PEB32_OFF_PROCESS_HEAP              0x18U
#define PEB32_OFF_KERNEL_CALLBACK_TABLE     0x2CU
#define PEB32_OFF_NT_GLOBAL_FLAG            0x68U
#define PEB32_OFF_OS_MAJOR_VERSION          0xA4U
#define PEB32_OFF_OS_MINOR_VERSION          0xA8U
#define PEB32_OFF_OS_BUILD_NUMBER           0xACU
#define PEB32_MIN_SIZE                      0x210U

#define TEB32_OFF_EXCEPTION_LIST            0x00U
#define TEB32_OFF_STACK_BASE                0x04U
#define TEB32_OFF_STACK_LIMIT               0x08U
#define TEB32_OFF_SUBSYSTEM_TIB             0x0CU
#define TEB32_OFF_SELF                      0x18U
#define TEB32_OFF_CLIENT_ID_PROC            0x20U
#define TEB32_OFF_CLIENT_ID_THREAD          0x24U
#define TEB32_OFF_PEB                       0x30U
#define TEB32_OFF_LAST_ERROR_VALUE          0x34U
#define TEB32_OFF_GDI_BATCH_COUNT           0xF70U
#define TEB32_MIN_SIZE                      0xF80U

/* Field IDs for PEB32 / TEB32 offset lookup */
#define PEB32_FIELD_BEING_DEBUGGED          0U
#define PEB32_FIELD_IMAGE_BASE_ADDRESS      1U
#define PEB32_FIELD_LDR                     2U
#define PEB32_FIELD_PROCESS_PARAMETERS      3U
#define PEB32_FIELD_NT_GLOBAL_FLAG          4U
#define PEB32_FIELD_PROCESS_HEAP            5U
#define PEB32_FIELD_KERNEL_CALLBACK_TABLE   6U

#define TEB32_FIELD_EXCEPTION_LIST          0U
#define TEB32_FIELD_STACK_BASE              1U
#define TEB32_FIELD_STACK_LIMIT             2U
#define TEB32_FIELD_CLIENT_ID_PROC          3U
#define TEB32_FIELD_CLIENT_ID_THREAD        4U
#define TEB32_FIELD_PEB                     5U
#define TEB32_FIELD_LAST_ERROR_VALUE        6U
#define TEB32_FIELD_SELF                    7U

/* ---- Static buffers in wasm32 linear memory ---- */

#define WOW64_PATH_BUF_SIZE                 512U

static uint8_t g_ctx32[WOW64_CONTEXT32_SIZE];
static uint8_t g_ctx64[CONTEXT64_SIZE];
static uint8_t g_path_in[WOW64_PATH_BUF_SIZE];
static uint8_t g_path_out[WOW64_PATH_BUF_SIZE];
static uint32_t g_path_out_len = 0U;

/* ---- Freestanding byte/endian helpers (no memcpy/memset imports) ---- */

static void zero_bytes(uint8_t *dst, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = 0U;
    }
}

static void copy_bytes(uint8_t *dst, const uint8_t *src, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        dst[i] = src[i];
    }
}

static uint16_t read_u16(const uint8_t *p) {
    return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8));
}

static void write_u16(uint8_t *p, uint16_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
}

static uint32_t read_u32(const uint8_t *p) {
    return (uint32_t)p[0]
         | ((uint32_t)p[1] << 8)
         | ((uint32_t)p[2] << 16)
         | ((uint32_t)p[3] << 24);
}

static void write_u32(uint8_t *p, uint32_t v) {
    p[0] = (uint8_t)(v & 0xFFU);
    p[1] = (uint8_t)((v >> 8) & 0xFFU);
    p[2] = (uint8_t)((v >> 16) & 0xFFU);
    p[3] = (uint8_t)((v >> 24) & 0xFFU);
}

static void write_u64_lo(uint8_t *p, uint32_t lo) {
    write_u32(p, lo);
    write_u32(p + 4U, 0U);
}

static uint8_t to_lower_ascii(uint8_t c) {
    if (c >= (uint8_t)'A' && c <= (uint8_t)'Z') {
        return (uint8_t)(c + 32U);
    }
    return c;
}

static uint8_t normalize_slash(uint8_t c) {
    if (c == (uint8_t)'/') {
        return (uint8_t)'\\';
    }
    return to_lower_ascii(c);
}

static uint32_t cstr_len(const char *s) {
    uint32_t n = 0U;
    while (s[n] != '\0') {
        n++;
    }
    return n;
}

static uint32_t starts_with_ci(const uint8_t *buf, uint32_t buf_len,
                               const char *prefix) {
    uint32_t plen = cstr_len(prefix);
    uint32_t i;
    if (buf_len < plen) {
        return 0U;
    }
    for (i = 0U; i < plen; i++) {
        if (normalize_slash(buf[i]) != normalize_slash((uint8_t)prefix[i])) {
            return 0U;
        }
    }
    return 1U;
}

/* Matches prefix on a path component boundary (end of string or '\'). */
static uint32_t matches_component_ci(const uint8_t *buf, uint32_t buf_len,
                                     const char *prefix) {
    uint32_t plen = cstr_len(prefix);
    if (!starts_with_ci(buf, buf_len, prefix)) {
        return 0U;
    }
    if (buf_len == plen) {
        return 1U;
    }
    return (normalize_slash(buf[plen]) == (uint8_t)'\\') ? 1U : 0U;
}

static uint32_t append_bytes(uint8_t *dst, uint32_t pos, uint32_t cap,
                             const uint8_t *src, uint32_t len) {
    uint32_t i;
    if (pos >= cap) {
        return pos;
    }
    for (i = 0U; i < len && (pos + i) < cap; i++) {
        dst[pos + i] = src[i];
    }
    return pos + i;
}

static uint32_t append_cstr(uint8_t *dst, uint32_t pos, uint32_t cap,
                            const char *s) {
    uint32_t len = cstr_len(s);
    return append_bytes(dst, pos, cap, (const uint8_t *)s, len);
}

/* ---- Buffer accessors for JS host ---- */

WASM_EXPORT uint32_t wow64_ctx32_ptr(void) {
    return (uint32_t)(uintptr_t)g_ctx32;
}

WASM_EXPORT uint32_t wow64_ctx32_size(void) {
    return WOW64_CONTEXT32_SIZE;
}

WASM_EXPORT uint32_t wow64_ctx64_ptr(void) {
    return (uint32_t)(uintptr_t)g_ctx64;
}

WASM_EXPORT uint32_t wow64_ctx64_size(void) {
    return CONTEXT64_SIZE;
}

WASM_EXPORT uint32_t wow64_path_in_ptr(void) {
    return (uint32_t)(uintptr_t)g_path_in;
}

WASM_EXPORT uint32_t wow64_path_out_ptr(void) {
    return (uint32_t)(uintptr_t)g_path_out;
}

WASM_EXPORT uint32_t wow64_path_buf_size(void) {
    return WOW64_PATH_BUF_SIZE;
}

WASM_EXPORT uint32_t wow64_path_out_len(void) {
    return g_path_out_len;
}

WASM_EXPORT void wow64_reset(void) {
    zero_bytes(g_ctx32, WOW64_CONTEXT32_SIZE);
    zero_bytes(g_ctx64, CONTEXT64_SIZE);
    zero_bytes(g_path_in, WOW64_PATH_BUF_SIZE);
    zero_bytes(g_path_out, WOW64_PATH_BUF_SIZE);
    g_path_out_len = 0U;
}

/* ---- 1. WOW64_CONTEXT32 <-> CONTEXT64 conversion & validation ---- */

WASM_EXPORT uint32_t wow64_validate_context_flags32(uint32_t flags) {
    if ((flags & WOW64_CONTEXT_i386) == 0U) {
        return 0U;
    }
    /* Reject unknown architecture bits or flag bits outside WOW64_CONTEXT_ALL. */
    if ((flags & ~(WOW64_CONTEXT_i386 | WOW64_CONTEXT_VALID_BITS)) != 0U) {
        return 0U;
    }
    return 1U;
}

WASM_EXPORT uint32_t wow64_validate_segment_selector(uint32_t selector,
                                                     uint8_t is_code) {
    uint32_t sel = selector & 0xFFFFU;
    if (sel == 0U) {
        /* Null selector is invalid for CS/SS/DS/ES in 32-bit user mode. */
        return 0U;
    }
    /* Must have RPL == 3 (ring-3 user mode). */
    if ((sel & RPL_MASK) != RPL_MASK) {
        return 0U;
    }
    if (is_code != 0U) {
        /* Accept standard x86 USER_CS (0x1B) or AMD64 compat-mode CS (0x23). */
        if (sel != USER_CS_32 && sel != USER_CS_CM) {
            return 0U;
        }
        return 1U;
    }
    /* Data / stack / TEB selectors in WOW64 ring-3. */
    if (sel == USER_DS_32 || sel == USER_FS_32 || sel == USER_CS_32) {
        return 1U;
    }
    return 0U;
}

WASM_EXPORT uint32_t wow64_sanitize_eflags(uint32_t eflags) {
    /* Clear privileged bits (IOPL, VM, NT) and force reserved bit 1 high. */
    return (eflags & ~USER_EFLAGS_SYSTEM_MASK) | USER_EFLAGS_RESERVED_MASK;
}

/*
 * Convert g_ctx32 (WOW64_CONTEXT32, 716B) -> g_ctx64 (CONTEXT64, 1232B).
 * Returns NTSTATUS.
 */
WASM_EXPORT uint32_t wow64_context32_to_context64(void) {
    uint32_t flags32 = read_u32(g_ctx32 + C32_OFF_CONTEXT_FLAGS);
    uint32_t flags64 = CONTEXT64_AMD64;
    uint32_t i;

    if (!wow64_validate_context_flags32(flags32)) {
        return NT51_STATUS_INVALID_PARAMETER;
    }

    zero_bytes(g_ctx64, CONTEXT64_SIZE);

    if ((flags32 & 0x01U) != 0U) { /* WOW64_CONTEXT_CONTROL */
        uint32_t cs = read_u32(g_ctx32 + C32_OFF_SEG_CS);
        uint32_t ss = read_u32(g_ctx32 + C32_OFF_SEG_SS);
        if (!wow64_validate_segment_selector(cs, 1U) ||
            !wow64_validate_segment_selector(ss, 0U)) {
            return NT51_STATUS_INVALID_PARAMETER;
        }
        flags64 |= 0x01U;
        write_u64_lo(g_ctx64 + C64_OFF_RBP, read_u32(g_ctx32 + C32_OFF_EBP));
        write_u64_lo(g_ctx64 + C64_OFF_RIP, read_u32(g_ctx32 + C32_OFF_EIP));
        write_u64_lo(g_ctx64 + C64_OFF_RSP, read_u32(g_ctx32 + C32_OFF_ESP));
        write_u16(g_ctx64 + C64_OFF_SEG_CS, (uint16_t)(cs & 0xFFFFU));
        write_u16(g_ctx64 + C64_OFF_SEG_SS, (uint16_t)(ss & 0xFFFFU));
        write_u32(g_ctx64 + C64_OFF_EFLAGS,
                  wow64_sanitize_eflags(read_u32(g_ctx32 + C32_OFF_EFLAGS)));
    }

    if ((flags32 & 0x02U) != 0U) { /* WOW64_CONTEXT_INTEGER */
        flags64 |= 0x02U;
        write_u64_lo(g_ctx64 + C64_OFF_RDI, read_u32(g_ctx32 + C32_OFF_EDI));
        write_u64_lo(g_ctx64 + C64_OFF_RSI, read_u32(g_ctx32 + C32_OFF_ESI));
        write_u64_lo(g_ctx64 + C64_OFF_RBX, read_u32(g_ctx32 + C32_OFF_EBX));
        write_u64_lo(g_ctx64 + C64_OFF_RDX, read_u32(g_ctx32 + C32_OFF_EDX));
        write_u64_lo(g_ctx64 + C64_OFF_RCX, read_u32(g_ctx32 + C32_OFF_ECX));
        write_u64_lo(g_ctx64 + C64_OFF_RAX, read_u32(g_ctx32 + C32_OFF_EAX));
    }

    if ((flags32 & 0x04U) != 0U) { /* WOW64_CONTEXT_SEGMENTS */
        uint32_t gs = read_u32(g_ctx32 + C32_OFF_SEG_GS);
        uint32_t fs = read_u32(g_ctx32 + C32_OFF_SEG_FS);
        uint32_t es = read_u32(g_ctx32 + C32_OFF_SEG_ES);
        uint32_t ds = read_u32(g_ctx32 + C32_OFF_SEG_DS);
        flags64 |= 0x04U;
        write_u16(g_ctx64 + C64_OFF_SEG_GS, (uint16_t)(gs & 0xFFFFU));
        write_u16(g_ctx64 + C64_OFF_SEG_FS, (uint16_t)(fs & 0xFFFFU));
        write_u16(g_ctx64 + C64_OFF_SEG_ES, (uint16_t)(es & 0xFFFFU));
        write_u16(g_ctx64 + C64_OFF_SEG_DS, (uint16_t)(ds & 0xFFFFU));
    }

    if ((flags32 & 0x10U) != 0U) { /* WOW64_CONTEXT_DEBUG_REGISTERS */
        flags64 |= 0x10U;
        write_u64_lo(g_ctx64 + C64_OFF_DR0, read_u32(g_ctx32 + C32_OFF_DR0));
        write_u64_lo(g_ctx64 + C64_OFF_DR1, read_u32(g_ctx32 + C32_OFF_DR1));
        write_u64_lo(g_ctx64 + C64_OFF_DR2, read_u32(g_ctx32 + C32_OFF_DR2));
        write_u64_lo(g_ctx64 + C64_OFF_DR3, read_u32(g_ctx32 + C32_OFF_DR3));
        write_u64_lo(g_ctx64 + C64_OFF_DR6, read_u32(g_ctx32 + C32_OFF_DR6));
        write_u64_lo(g_ctx64 + C64_OFF_DR7, read_u32(g_ctx32 + C32_OFF_DR7));
    }

    if ((flags32 & 0x20U) != 0U) { /* WOW64_CONTEXT_EXTENDED_REGISTERS (FXSAVE) */
        flags64 |= 0x08U;
        copy_bytes(g_ctx64 + C64_OFF_FLT_SAVE,
                   g_ctx32 + C32_OFF_EXT_REGS,
                   WOW64_MAX_SUPPORTED_EXTENSION);
    } else if ((flags32 & 0x08U) != 0U) { /* WOW64_CONTEXT_FLOATING_POINT (FSAVE) */
        flags64 |= 0x08U;
        write_u16(g_ctx64 + C64_OFF_FLT_SAVE + 0U,
                  (uint16_t)read_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 0U));
        write_u16(g_ctx64 + C64_OFF_FLT_SAVE + 2U,
                  (uint16_t)read_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 4U));
        write_u16(g_ctx64 + C64_OFF_FLT_SAVE + 4U,
                  (uint16_t)read_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 8U));
        write_u32(g_ctx64 + C64_OFF_FLT_SAVE + 8U,
                  read_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 12U));
        write_u32(g_ctx64 + C64_OFF_FLT_SAVE + 12U,
                  read_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 16U));
        write_u32(g_ctx64 + C64_OFF_FLT_SAVE + 16U,
                  read_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 20U));
        write_u32(g_ctx64 + C64_OFF_FLT_SAVE + 20U,
                  read_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 24U));
        /* Copy 8 x 10-byte x87 registers into 16-byte FXSAVE slots at +32. */
        for (i = 0U; i < 8U; i++) {
            copy_bytes(g_ctx64 + C64_OFF_FLT_SAVE + 32U + (i * 16U),
                       g_ctx32 + C32_OFF_FLOAT_SAVE + 28U + (i * 10U),
                       10U);
        }
    }

    write_u32(g_ctx64 + C64_OFF_CONTEXT_FLAGS, flags64);
    return NT51_STATUS_SUCCESS;
}

/*
 * Convert g_ctx64 (CONTEXT64, 1232B) -> g_ctx32 (WOW64_CONTEXT32, 716B).
 * Returns NTSTATUS. Fails with STATUS_INTEGER_OVERFLOW if upper 32 bits of
 * any converted active RIP/RSP/RBP/GPR are non-zero.
 */
WASM_EXPORT uint32_t wow64_context64_to_context32(void) {
    uint32_t flags64 = read_u32(g_ctx64 + C64_OFF_CONTEXT_FLAGS);
    uint32_t flags32 = WOW64_CONTEXT_i386;
    uint32_t i;

    if ((flags64 & CONTEXT64_AMD64) == 0U) {
        return NT51_STATUS_INVALID_PARAMETER;
    }

    zero_bytes(g_ctx32, WOW64_CONTEXT32_SIZE);

    if ((flags64 & 0x01U) != 0U) { /* CONTEXT64_CONTROL */
        if (read_u32(g_ctx64 + C64_OFF_RIP + 4U) != 0U ||
            read_u32(g_ctx64 + C64_OFF_RSP + 4U) != 0U ||
            read_u32(g_ctx64 + C64_OFF_RBP + 4U) != 0U) {
            return NT51_STATUS_INTEGER_OVERFLOW;
        }
        flags32 |= 0x01U;
        write_u32(g_ctx32 + C32_OFF_EBP, read_u32(g_ctx64 + C64_OFF_RBP));
        write_u32(g_ctx32 + C32_OFF_EIP, read_u32(g_ctx64 + C64_OFF_RIP));
        write_u32(g_ctx32 + C32_OFF_ESP, read_u32(g_ctx64 + C64_OFF_RSP));
        write_u32(g_ctx32 + C32_OFF_SEG_CS, (uint32_t)read_u16(g_ctx64 + C64_OFF_SEG_CS));
        write_u32(g_ctx32 + C32_OFF_SEG_SS, (uint32_t)read_u16(g_ctx64 + C64_OFF_SEG_SS));
        write_u32(g_ctx32 + C32_OFF_EFLAGS,
                  wow64_sanitize_eflags(read_u32(g_ctx64 + C64_OFF_EFLAGS)));
    }

    if ((flags64 & 0x02U) != 0U) { /* CONTEXT64_INTEGER */
        flags32 |= 0x02U;
        write_u32(g_ctx32 + C32_OFF_EDI, read_u32(g_ctx64 + C64_OFF_RDI));
        write_u32(g_ctx32 + C32_OFF_ESI, read_u32(g_ctx64 + C64_OFF_RSI));
        write_u32(g_ctx32 + C32_OFF_EBX, read_u32(g_ctx64 + C64_OFF_RBX));
        write_u32(g_ctx32 + C32_OFF_EDX, read_u32(g_ctx64 + C64_OFF_RDX));
        write_u32(g_ctx32 + C32_OFF_ECX, read_u32(g_ctx64 + C64_OFF_RCX));
        write_u32(g_ctx32 + C32_OFF_EAX, read_u32(g_ctx64 + C64_OFF_RAX));
    }

    if ((flags64 & 0x04U) != 0U) { /* CONTEXT64_SEGMENTS */
        flags32 |= 0x04U;
        write_u32(g_ctx32 + C32_OFF_SEG_GS, (uint32_t)read_u16(g_ctx64 + C64_OFF_SEG_GS));
        write_u32(g_ctx32 + C32_OFF_SEG_FS, (uint32_t)read_u16(g_ctx64 + C64_OFF_SEG_FS));
        write_u32(g_ctx32 + C32_OFF_SEG_ES, (uint32_t)read_u16(g_ctx64 + C64_OFF_SEG_ES));
        write_u32(g_ctx32 + C32_OFF_SEG_DS, (uint32_t)read_u16(g_ctx64 + C64_OFF_SEG_DS));
    }

    if ((flags64 & 0x10U) != 0U) { /* CONTEXT64_DEBUG_REGISTERS */
        flags32 |= 0x10U;
        write_u32(g_ctx32 + C32_OFF_DR0, read_u32(g_ctx64 + C64_OFF_DR0));
        write_u32(g_ctx32 + C32_OFF_DR1, read_u32(g_ctx64 + C64_OFF_DR1));
        write_u32(g_ctx32 + C32_OFF_DR2, read_u32(g_ctx64 + C64_OFF_DR2));
        write_u32(g_ctx32 + C32_OFF_DR3, read_u32(g_ctx64 + C64_OFF_DR3));
        write_u32(g_ctx32 + C32_OFF_DR6, read_u32(g_ctx64 + C64_OFF_DR6));
        write_u32(g_ctx32 + C32_OFF_DR7, read_u32(g_ctx64 + C64_OFF_DR7));
    }

    if ((flags64 & 0x08U) != 0U) { /* CONTEXT64_FLOATING_POINT */
        flags32 |= 0x08U | 0x20U;
        copy_bytes(g_ctx32 + C32_OFF_EXT_REGS,
                   g_ctx64 + C64_OFF_FLT_SAVE,
                   WOW64_MAX_SUPPORTED_EXTENSION);
        write_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 0U,
                  (uint32_t)read_u16(g_ctx64 + C64_OFF_FLT_SAVE + 0U));
        write_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 4U,
                  (uint32_t)read_u16(g_ctx64 + C64_OFF_FLT_SAVE + 2U));
        write_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 8U,
                  (uint32_t)read_u16(g_ctx64 + C64_OFF_FLT_SAVE + 4U));
        write_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 12U,
                  read_u32(g_ctx64 + C64_OFF_FLT_SAVE + 8U));
        write_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 16U,
                  read_u32(g_ctx64 + C64_OFF_FLT_SAVE + 12U));
        write_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 20U,
                  read_u32(g_ctx64 + C64_OFF_FLT_SAVE + 16U));
        write_u32(g_ctx32 + C32_OFF_FLOAT_SAVE + 24U,
                  read_u32(g_ctx64 + C64_OFF_FLT_SAVE + 20U));
        for (i = 0U; i < 8U; i++) {
            copy_bytes(g_ctx32 + C32_OFF_FLOAT_SAVE + 28U + (i * 10U),
                       g_ctx64 + C64_OFF_FLT_SAVE + 32U + (i * 16U),
                       10U);
        }
    }

    write_u32(g_ctx32 + C32_OFF_CONTEXT_FLAGS, flags32);
    return NT51_STATUS_SUCCESS;
}

/* ---- 2. PEB32 / TEB32 offset validation helpers (wow64t.h / pebteb.h) ---- */

WASM_EXPORT uint32_t wow64_peb32_field_offset(uint32_t field_id) {
    switch (field_id) {
        case PEB32_FIELD_BEING_DEBUGGED:        return PEB32_OFF_BEING_DEBUGGED;
        case PEB32_FIELD_IMAGE_BASE_ADDRESS:    return PEB32_OFF_IMAGE_BASE_ADDRESS;
        case PEB32_FIELD_LDR:                   return PEB32_OFF_LDR;
        case PEB32_FIELD_PROCESS_PARAMETERS:    return PEB32_OFF_PROCESS_PARAMETERS;
        case PEB32_FIELD_NT_GLOBAL_FLAG:        return PEB32_OFF_NT_GLOBAL_FLAG;
        case PEB32_FIELD_PROCESS_HEAP:          return PEB32_OFF_PROCESS_HEAP;
        case PEB32_FIELD_KERNEL_CALLBACK_TABLE: return PEB32_OFF_KERNEL_CALLBACK_TABLE;
        default:                                return 0xFFFFFFFFU;
    }
}

WASM_EXPORT uint32_t wow64_teb32_field_offset(uint32_t field_id) {
    switch (field_id) {
        case TEB32_FIELD_EXCEPTION_LIST:        return TEB32_OFF_EXCEPTION_LIST;
        case TEB32_FIELD_STACK_BASE:            return TEB32_OFF_STACK_BASE;
        case TEB32_FIELD_STACK_LIMIT:           return TEB32_OFF_STACK_LIMIT;
        case TEB32_FIELD_CLIENT_ID_PROC:        return TEB32_OFF_CLIENT_ID_PROC;
        case TEB32_FIELD_CLIENT_ID_THREAD:      return TEB32_OFF_CLIENT_ID_THREAD;
        case TEB32_FIELD_PEB:                   return TEB32_OFF_PEB;
        case TEB32_FIELD_LAST_ERROR_VALUE:      return TEB32_OFF_LAST_ERROR_VALUE;
        case TEB32_FIELD_SELF:                  return TEB32_OFF_SELF;
        default:                                return 0xFFFFFFFFU;
    }
}

WASM_EXPORT uint32_t wow64_validate_peb32_offset(uint32_t field_id,
                                                 uint32_t offset,
                                                 uint32_t struct_size) {
    uint32_t expected = wow64_peb32_field_offset(field_id);
    if (expected == 0xFFFFFFFFU) {
        return NT51_STATUS_INVALID_PARAMETER;
    }
    if (struct_size < PEB32_MIN_SIZE || offset >= struct_size) {
        return NT51_STATUS_BUFFER_TOO_SMALL;
    }
    if (offset != expected) {
        return NT51_STATUS_DATATYPE_MISALIGNMENT;
    }
    return NT51_STATUS_SUCCESS;
}

WASM_EXPORT uint32_t wow64_validate_teb32_offset(uint32_t field_id,
                                                 uint32_t offset,
                                                 uint32_t struct_size) {
    uint32_t expected = wow64_teb32_field_offset(field_id);
    if (expected == 0xFFFFFFFFU) {
        return NT51_STATUS_INVALID_PARAMETER;
    }
    if (struct_size < TEB32_MIN_SIZE || offset >= struct_size) {
        return NT51_STATUS_BUFFER_TOO_SMALL;
    }
    if (offset != expected) {
        return NT51_STATUS_DATATYPE_MISALIGNMENT;
    }
    return NT51_STATUS_SUCCESS;
}

/* ---- 3. Registry path reflector/redirector (base/wow64/regremap/regmisc.c) ---- */

static const char *const g_reg_exempt_subkeys[] = {
    "Classes",
    "Clients",
    "Policies",
    "RegisteredApplications",
    "Microsoft\\SystemCertificates",
    "Microsoft\\EnterpriseCertificates",
    "Microsoft\\Cryptography\\Services",
    "Microsoft\\Cryptography\\Calais\\Current",
    "Microsoft\\Cryptography\\Calais\\Readers",
    "Microsoft\\MSMQ",
    "Microsoft\\RAS",
    "Microsoft\\Driver Signing",
    "Microsoft\\Non-Driver Signing",
    "Microsoft\\Windows\\CurrentVersion\\Policies",
    "Microsoft\\Windows\\CurrentVersion\\Setup",
    "Microsoft\\Windows NT\\CurrentVersion\\ProfileList",
    "Microsoft\\Windows NT\\CurrentVersion\\Perflib",
    "Microsoft\\Windows NT\\CurrentVersion\\Print",
    "Microsoft\\Windows NT\\CurrentVersion\\Ports",
    "Microsoft\\Windows NT\\CurrentVersion\\Fonts",
    "Microsoft\\Windows NT\\CurrentVersion\\Time Zones",
    "Microsoft\\CTF\\TIP",
    "Microsoft\\CTF\\SystemShared"
};

#define REG_EXEMPT_COUNT (sizeof(g_reg_exempt_subkeys) / sizeof(g_reg_exempt_subkeys[0]))

static uint32_t is_reg_subkey_exempt(const uint8_t *sub, uint32_t sub_len) {
    uint32_t i;
    for (i = 0U; i < (uint32_t)REG_EXEMPT_COUNT; i++) {
        if (matches_component_ci(sub, sub_len, g_reg_exempt_subkeys[i])) {
            return 1U;
        }
    }
    return 0U;
}

/*
 * Return length of the HKLM\SOFTWARE\ prefix if present (supporting both
 * "HKLM\SOFTWARE" and NT kernel "\REGISTRY\MACHINE\SOFTWARE"), else 0.
 */
static uint32_t match_hklm_software_prefix(const uint8_t *buf, uint32_t len) {
    if (matches_component_ci(buf, len, "HKLM\\SOFTWARE")) {
        return 13U;
    }
    if (matches_component_ci(buf, len, "HKEY_LOCAL_MACHINE\\SOFTWARE")) {
        return 27U;
    }
    if (matches_component_ci(buf, len, "\\REGISTRY\\MACHINE\\SOFTWARE")) {
        return 26U;
    }
    return 0U;
}

/*
 * Redirect or unredirect a registry path in g_path_in[0..in_len] into g_path_out.
 * direction: 0 = 32-bit view (insert Wow6432Node), 1 = 64-bit view (strip Wow6432Node).
 * Returns: 1 if redirected/modified, 0 if unchanged/exempt, 0xFFFFFFFF on error.
 */
WASM_EXPORT uint32_t wow64_reg_redirect_path(uint32_t in_len, uint8_t direction) {
    uint32_t prefix_len;
    uint32_t rest_off;
    uint32_t rest_len;
    uint32_t out_pos = 0U;
    const uint8_t *rest;

    if (in_len == 0U || in_len >= WOW64_PATH_BUF_SIZE) {
        return 0xFFFFFFFFU;
    }

    zero_bytes(g_path_out, WOW64_PATH_BUF_SIZE);
    prefix_len = match_hklm_software_prefix(g_path_in, in_len);
    if (prefix_len == 0U || prefix_len >= in_len) {
        copy_bytes(g_path_out, g_path_in, in_len);
        g_path_out_len = in_len;
        return 0U;
    }

    /* Skip leading separator after SOFTWARE. */
    rest_off = prefix_len;
    if (normalize_slash(g_path_in[rest_off]) == (uint8_t)'\\') {
        rest_off++;
    }
    rest = g_path_in + rest_off;
    rest_len = in_len - rest_off;

    if (direction == 0U) {
        /* Already under Wow6432Node? Keep as-is. */
        if (matches_component_ci(rest, rest_len, "Wow6432Node")) {
            copy_bytes(g_path_out, g_path_in, in_len);
            g_path_out_len = in_len;
            return 0U;
        }
        /* Shared / exempt key? Keep as-is. */
        if (is_reg_subkey_exempt(rest, rest_len)) {
            copy_bytes(g_path_out, g_path_in, in_len);
            g_path_out_len = in_len;
            return 0U;
        }
        /* Insert \Wow6432Node\ after HKLM\SOFTWARE. */
        out_pos = append_bytes(g_path_out, out_pos, WOW64_PATH_BUF_SIZE - 1U,
                               g_path_in, prefix_len);
        out_pos = append_cstr(g_path_out, out_pos, WOW64_PATH_BUF_SIZE - 1U,
                              "\\Wow6432Node\\");
        out_pos = append_bytes(g_path_out, out_pos, WOW64_PATH_BUF_SIZE - 1U,
                               rest, rest_len);
        g_path_out_len = out_pos;
        return 1U;
    }

    /* direction == 1: reflect/strip Wow6432Node back to 64-bit view. */
    if (!matches_component_ci(rest, rest_len, "Wow6432Node")) {
        copy_bytes(g_path_out, g_path_in, in_len);
        g_path_out_len = in_len;
        return 0U;
    }
    out_pos = append_bytes(g_path_out, out_pos, WOW64_PATH_BUF_SIZE - 1U,
                           g_path_in, prefix_len);
    if (rest_len > 11U) {
        out_pos = append_bytes(g_path_out, out_pos, WOW64_PATH_BUF_SIZE - 1U,
                               rest + 11U, rest_len - 11U);
    }
    g_path_out_len = out_pos;
    return 1U;
}

/* ---- 4. Filesystem path redirector (base/wow64/wow64/thnkhlpr.c) ---- */

static const char *const g_fs_exempt_subpaths[] = {
    "drivers\\etc",
    "spool",
    "tasks",
    "catroot",
    "catroot2",
    "logfiles"
};

#define FS_EXEMPT_COUNT (sizeof(g_fs_exempt_subpaths) / sizeof(g_fs_exempt_subpaths[0]))

static uint32_t is_fs_subpath_exempt(const uint8_t *sub, uint32_t sub_len) {
    uint32_t i;
    for (i = 0U; i < (uint32_t)FS_EXEMPT_COUNT; i++) {
        if (matches_component_ci(sub, sub_len, g_fs_exempt_subpaths[i])) {
            return 1U;
        }
    }
    return 0U;
}

/*
 * Locate "\Windows\" (or "\SystemRoot\") prefix and return offset immediately
 * after the trailing backslash, or 0 if not found.
 */
static uint32_t find_windows_dir_end(const uint8_t *buf, uint32_t len) {
    uint32_t i;
    for (i = 0U; i < len; i++) {
        if (normalize_slash(buf[i]) != (uint8_t)'\\') {
            continue;
        }
        if (matches_component_ci(buf + i, len - i, "\\Windows")) {
            return i + 8U;
        }
        if (matches_component_ci(buf + i, len - i, "\\SystemRoot")) {
            return i + 11U;
        }
    }
    return 0U;
}

/*
 * Redirect filesystem path in g_path_in[0..in_len] into g_path_out.
 * - \Windows\System32\<subpath> -> \Windows\SysWOW64\<subpath>
 *   unless <subpath> is exempt (drivers\etc, spool, tasks, catroot, catroot2, logfiles).
 * - \Windows\Sysnative\<subpath> -> \Windows\System32\<subpath> (bypass).
 * Returns: 1 if redirected, 0 if unchanged/exempt, 0xFFFFFFFF on error.
 */
WASM_EXPORT uint32_t wow64_fs_redirect_path(uint32_t in_len) {
    uint32_t win_end;
    uint32_t seg_off;
    uint32_t sub_off;
    uint32_t sub_len;
    uint32_t out_pos = 0U;

    if (in_len == 0U || in_len >= WOW64_PATH_BUF_SIZE) {
        return 0xFFFFFFFFU;
    }

    zero_bytes(g_path_out, WOW64_PATH_BUF_SIZE);
    win_end = find_windows_dir_end(g_path_in, in_len);
    if (win_end == 0U || win_end >= in_len) {
        copy_bytes(g_path_out, g_path_in, in_len);
        g_path_out_len = in_len;
        return 0U;
    }

    seg_off = win_end;
    if (normalize_slash(g_path_in[seg_off]) == (uint8_t)'\\') {
        seg_off++;
    }

    /* Check Sysnative alias -> real System32 (never redirected to SysWOW64). */
    if (matches_component_ci(g_path_in + seg_off, in_len - seg_off, "Sysnative")) {
        out_pos = append_bytes(g_path_out, out_pos, WOW64_PATH_BUF_SIZE - 1U,
                               g_path_in, seg_off);
        out_pos = append_cstr(g_path_out, out_pos, WOW64_PATH_BUF_SIZE - 1U,
                              "System32");
        sub_off = seg_off + 9U;
        if (sub_off < in_len) {
            out_pos = append_bytes(g_path_out, out_pos, WOW64_PATH_BUF_SIZE - 1U,
                                   g_path_in + sub_off, in_len - sub_off);
        }
        g_path_out_len = out_pos;
        return 1U;
    }

    if (!matches_component_ci(g_path_in + seg_off, in_len - seg_off, "System32")) {
        copy_bytes(g_path_out, g_path_in, in_len);
        g_path_out_len = in_len;
        return 0U;
    }

    sub_off = seg_off + 8U;
    if (sub_off < in_len && normalize_slash(g_path_in[sub_off]) == (uint8_t)'\\') {
        sub_off++;
    }
    sub_len = (sub_off <= in_len) ? (in_len - sub_off) : 0U;

    if (sub_len > 0U && is_fs_subpath_exempt(g_path_in + sub_off, sub_len)) {
        copy_bytes(g_path_out, g_path_in, in_len);
        g_path_out_len = in_len;
        return 0U;
    }

    out_pos = append_bytes(g_path_out, out_pos, WOW64_PATH_BUF_SIZE - 1U,
                           g_path_in, seg_off);
    out_pos = append_cstr(g_path_out, out_pos, WOW64_PATH_BUF_SIZE - 1U,
                          "SysWOW64");
    if (seg_off + 8U < in_len) {
        out_pos = append_bytes(g_path_out, out_pos, WOW64_PATH_BUF_SIZE - 1U,
                               g_path_in + seg_off + 8U,
                               in_len - (seg_off + 8U));
    }
    g_path_out_len = out_pos;
    return 1U;
}

/* ---- 5. HANDLE / Pointer / SIZE_T conversion & validation ---- */

/*
 * NT 5.1 HandleToHandle32: HANDLEs are sign-extended 32-bit values in WOW64
 * (pseudo-handles like GetCurrentProcess() = -1 / 0xFFFFFFFFFFFFFFFFULL).
 * Returns 1 if valid (hi is 0 or 0xFFFFFFFF matching bit 31), 0 if truncated.
 */
WASM_EXPORT uint32_t wow64_handle_to_handle32_valid(uint32_t lo, uint32_t hi) {
    uint32_t expected_hi = ((lo & 0x80000000U) != 0U) ? 0xFFFFFFFFU : 0U;
    return (hi == expected_hi) ? 1U : 0U;
}

WASM_EXPORT uint32_t wow64_handle_to_handle32(uint32_t lo, uint32_t hi) {
    (void)hi;
    return lo;
}

/* Returns upper 32 bits of sign-extended 64-bit HANDLE for Handle32ToHandle. */
WASM_EXPORT uint32_t wow64_handle32_to_handle_hi(uint32_t h32) {
    return ((h32 & 0x80000000U) != 0U) ? 0xFFFFFFFFU : 0U;
}

/*
 * NT 5.1 PtrToPtr32: WOW64 user-mode pointers are zero-extended 32-bit values.
 * Valid when upper 32 bits are 0.
 */
WASM_EXPORT uint32_t wow64_ptr_to_ptr32_valid(uint32_t lo, uint32_t hi) {
    (void)lo;
    return (hi == 0U) ? 1U : 0U;
}

WASM_EXPORT uint32_t wow64_ptr_to_ptr32(uint32_t lo, uint32_t hi) {
    (void)hi;
    return lo;
}

/* Returns upper 32 bits of zero-extended 64-bit pointer (always 0). */
WASM_EXPORT uint32_t wow64_ptr32_to_ptr_hi(uint32_t p32) {
    (void)p32;
    return 0U;
}

/*
 * Wow64ThunkSIZE_T64TO32 (base/wow64/inc/thnkhlpr.h):
 * Saturates at 0xFFFFFFFF when hi != 0.
 */
WASM_EXPORT uint32_t wow64_size_t_64to32(uint32_t lo, uint32_t hi) {
    return (hi != 0U) ? 0xFFFFFFFFU : lo;
}

/* Canonical AMD64 virtual address check (bits 63..47 all equal bit 47). */
WASM_EXPORT uint32_t wow64_is_canonical_ptr64(uint32_t lo, uint32_t hi) {
    uint32_t top = hi >> 15;
    (void)lo;
    return (top == 0U || top == 0x1FFFFU) ? 1U : 0U;
}
