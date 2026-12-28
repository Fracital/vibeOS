/*
 * x86_cpuid_msr.c - x86 / x86-64 CPUID leaf encoder/decoder and architectural
 * MSR table/validator ported to standalone freestanding wasm32 C.
 *
 * Origins in this repository:
 *   - rust/crates/vibe-cpu/src/cpuid.rs (default Intel Core i7-10700K profile,
 *     CPUID leaves 0x00..0x1F and 0x80000000..0x80000008, cache/topology/XSAVE)
 *   - src/dos/cpuidMsr.ts (UnifiedMsrBank and CpuIdController architectural MSR
 *     addresses, reset values, writable masks, EFER.LMA and canonical48 checks)
 *
 * References:
 *   - Intel SDM Vol. 2A CPUID instruction (Tables 3-8, 3-17)
 *   - Intel SDM Vol. 4 Model-Specific Registers
 *   - AMD64 Architecture Programmer's Manual Vol. 2 / Vol. 3 (CPUID, SVM, MSRs)
 *
 * Build constraints:
 *   - Standalone freestanding wasm32, 0 imports, 0 warnings (-Wall -Wextra -Werror).
 *   - Static buffers only (64 KiB wasm32 stack limit).
 *   - No libc memcpy/memset/memcmp imports emitted.
 *   - No signed char ABI parameters (uint8_t / BYTE only).
 *   - Plain ASCII only. No fake stubs or placeholders.
 */

#include <stddef.h>
#include <stdint.h>

#define WASM_EXPORT __attribute__((visibility("default")))
#define INTERNAL    __attribute__((visibility("hidden")))

/* ---- Base types (ILP32 wasm32 layout) ---- */

typedef uint8_t  BYTE;
typedef uint16_t WORD;
typedef uint32_t DWORD;
typedef uint64_t QWORD;

/* ---- Module metadata ---- */

#define CPUID_MSR_VERSION 0x00010000u
#define SCRATCH_BUF_SIZE  4096u

static BYTE g_scratch[SCRATCH_BUF_SIZE];

/* ---- Vendor identifiers ---- */

#define VENDOR_UNKNOWN        0u
#define VENDOR_GENUINE_INTEL  1u
#define VENDOR_AUTHENTIC_AMD  2u

/* ---- CPUID default profile (matches rust/crates/vibe-cpu/src/cpuid.rs) ---- */

#define DEFAULT_FAMILY        6u
#define DEFAULT_MODEL         0xA5u
#define DEFAULT_STEPPING      5u
#define DEFAULT_MAX_BASIC     0x1Fu
#define DEFAULT_MAX_EXT       0x80000008u
#define DEFAULT_PHYS_BITS     40u
#define DEFAULT_VIRT_BITS     48u
#define DEFAULT_CRYSTAL_HZ    24000000u
#define DEFAULT_TSC_NUM       250u
#define DEFAULT_TSC_DEN       2u
#define DEFAULT_BASE_MHZ      3000u
#define DEFAULT_MAX_MHZ       4800u
#define DEFAULT_BUS_MHZ       100u

#define XSAVE_BASE_SIZE       576u
#define XSAVE_YMM_HI_OFFSET   576u
#define XSAVE_YMM_HI_SIZE     256u
#define XSAVE_MAX_SIZE        (XSAVE_BASE_SIZE + XSAVE_YMM_HI_SIZE)

#define XCR0_X87              (1ULL << 0)
#define XCR0_SSE              (1ULL << 1)
#define XCR0_AVX              (1ULL << 2)
#define XCR0_SUPPORTED_MASK   (XCR0_X87 | XCR0_SSE | XCR0_AVX)

/* ---- CPUID register indices ---- */

#define REG_EAX 0u
#define REG_EBX 1u
#define REG_ECX 2u
#define REG_EDX 3u

/* ---- Leaf 0x01 ECX feature bits ---- */

#define CPUID_1_ECX_SSE3         (1u << 0)
#define CPUID_1_ECX_PCLMULQDQ    (1u << 1)
#define CPUID_1_ECX_MONITOR      (1u << 3)
#define CPUID_1_ECX_VMX          (1u << 5)
#define CPUID_1_ECX_SSSE3        (1u << 9)
#define CPUID_1_ECX_FMA          (1u << 12)
#define CPUID_1_ECX_CX16         (1u << 13)
#define CPUID_1_ECX_PCID         (1u << 17)
#define CPUID_1_ECX_SSE4_1       (1u << 19)
#define CPUID_1_ECX_SSE4_2       (1u << 20)
#define CPUID_1_ECX_X2APIC       (1u << 21)
#define CPUID_1_ECX_MOVBE        (1u << 22)
#define CPUID_1_ECX_POPCNT       (1u << 23)
#define CPUID_1_ECX_TSC_DEADLINE (1u << 24)
#define CPUID_1_ECX_AES          (1u << 25)
#define CPUID_1_ECX_XSAVE        (1u << 26)
#define CPUID_1_ECX_OSXSAVE      (1u << 27)
#define CPUID_1_ECX_AVX          (1u << 28)
#define CPUID_1_ECX_F16C         (1u << 29)
#define CPUID_1_ECX_RDRAND       (1u << 30)
#define CPUID_1_ECX_HYPERVISOR   (1u << 31)

/* ---- Leaf 0x01 EDX feature bits ---- */

#define CPUID_1_EDX_FPU          (1u << 0)
#define CPUID_1_EDX_VME          (1u << 1)
#define CPUID_1_EDX_DE           (1u << 2)
#define CPUID_1_EDX_PSE          (1u << 3)
#define CPUID_1_EDX_TSC          (1u << 4)
#define CPUID_1_EDX_MSR          (1u << 5)
#define CPUID_1_EDX_PAE          (1u << 6)
#define CPUID_1_EDX_MCE          (1u << 7)
#define CPUID_1_EDX_CX8          (1u << 8)
#define CPUID_1_EDX_APIC         (1u << 9)
#define CPUID_1_EDX_SEP          (1u << 11)
#define CPUID_1_EDX_MTRR         (1u << 12)
#define CPUID_1_EDX_PGE          (1u << 13)
#define CPUID_1_EDX_MCA          (1u << 14)
#define CPUID_1_EDX_CMOV         (1u << 15)
#define CPUID_1_EDX_PAT          (1u << 16)
#define CPUID_1_EDX_PSE36        (1u << 17)
#define CPUID_1_EDX_CLFSH        (1u << 19)
#define CPUID_1_EDX_MMX          (1u << 23)
#define CPUID_1_EDX_FXSR         (1u << 24)
#define CPUID_1_EDX_SSE          (1u << 25)
#define CPUID_1_EDX_SSE2         (1u << 26)
#define CPUID_1_EDX_HTT          (1u << 28)

/* ---- Leaf 0x07 subleaf 0 EBX/ECX/EDX feature bits ---- */

#define CPUID_7_EBX_FSGSBASE     (1u << 0)
#define CPUID_7_EBX_TSC_ADJUST   (1u << 1)
#define CPUID_7_EBX_BMI1         (1u << 3)
#define CPUID_7_EBX_AVX2         (1u << 5)
#define CPUID_7_EBX_SMEP         (1u << 7)
#define CPUID_7_EBX_BMI2         (1u << 8)
#define CPUID_7_EBX_ERMS         (1u << 9)
#define CPUID_7_EBX_INVPCID      (1u << 10)
#define CPUID_7_EBX_RDSEED       (1u << 18)
#define CPUID_7_EBX_ADX          (1u << 19)
#define CPUID_7_EBX_SMAP         (1u << 20)
#define CPUID_7_EBX_CLFLUSHOPT   (1u << 23)
#define CPUID_7_EBX_SHA          (1u << 29)

#define CPUID_7_ECX_RDPID        (1u << 22)

#define CPUID_7_EDX_IBRS_IBPB         (1u << 26)
#define CPUID_7_EDX_STIBP             (1u << 27)
#define CPUID_7_EDX_ARCH_CAPABILITIES (1u << 29)
#define CPUID_7_EDX_SSBD              (1u << 31)

/* ---- Extended leaf 0x80000001 ECX/EDX feature bits ---- */

#define CPUID_EXT1_ECX_LAHF_LM   (1u << 0)
#define CPUID_EXT1_ECX_SVM       (1u << 2)
#define CPUID_EXT1_ECX_LZCNT     (1u << 5)
#define CPUID_EXT1_ECX_PREFETCHW (1u << 8)

#define CPUID_EXT1_EDX_SYSCALL   (1u << 11)
#define CPUID_EXT1_EDX_NX        (1u << 20)
#define CPUID_EXT1_EDX_PDPE1GB   (1u << 26)
#define CPUID_EXT1_EDX_RDTSCP    (1u << 27)
#define CPUID_EXT1_EDX_LM        (1u << 29)

/* ---- Architectural MSR addresses ---- */

#define MSR_IA32_APIC_BASE         0x0000001Bu
#define MSR_IA32_SPEC_CTRL         0x00000048u
#define MSR_IA32_PRED_CMD          0x00000049u
#define MSR_IA32_BIOS_SIGN_ID      0x0000008Bu
#define MSR_IA32_MTRRCAP           0x000000FEu
#define MSR_IA32_ARCH_CAPABILITIES 0x0000010Au
#define MSR_IA32_SYSENTER_CS       0x00000174u
#define MSR_IA32_SYSENTER_ESP      0x00000175u
#define MSR_IA32_SYSENTER_EIP      0x00000176u
#define MSR_IA32_MISC_ENABLE       0x000001A0u
#define MSR_IA32_MTRR_PHYSBASE0    0x00000200u
#define MSR_IA32_MTRR_PHYS_END     0x0000020Fu
#define MSR_IA32_MTRR_FIX64K_00000 0x00000250u
#define MSR_IA32_MTRR_FIX16K_80000 0x00000258u
#define MSR_IA32_MTRR_FIX16K_A0000 0x00000259u
#define MSR_IA32_MTRR_FIX4K_C0000  0x00000268u
#define MSR_IA32_MTRR_FIX4K_F8000  0x0000026Fu
#define MSR_IA32_PAT               0x00000277u
#define MSR_IA32_MTRR_DEF_TYPE     0x000002FFu
#define MSR_IA32_TSC_DEADLINE      0x000006E0u
#define MSR_IA32_XSS               0x00000DA0u
#define MSR_IA32_EFER              0xC0000080u
#define MSR_IA32_STAR              0xC0000081u
#define MSR_IA32_LSTAR             0xC0000082u
#define MSR_IA32_CSTAR             0xC0000083u
#define MSR_IA32_SFMASK            0xC0000084u
#define MSR_IA32_FS_BASE           0xC0000100u
#define MSR_IA32_GS_BASE           0xC0000101u
#define MSR_IA32_KERNEL_GS_BASE    0xC0000102u
#define MSR_IA32_TSC_AUX           0xC0000103u

/* ---- MSR bit constants and reset values ---- */

#define APIC_BASE_DEFAULT_BSP      0x00000000FEE00900ULL
#define APIC_BASE_BSP              (1ULL << 8)
#define APIC_BASE_EXTD             (1ULL << 10)
#define APIC_BASE_ENABLE           (1ULL << 11)

#define EFER_SCE                   (1ULL << 0)
#define EFER_LME                   (1ULL << 8)
#define EFER_LMA                   (1ULL << 10)
#define EFER_NXE                   (1ULL << 11)
#define EFER_WRITABLE_MASK         (EFER_SCE | EFER_LME | EFER_NXE)

#define DEFAULT_MTRRCAP            0x0000000000000508ULL
#define DEFAULT_PAT                0x0007040600070406ULL
#define DEFAULT_MTRR_DEF_TYPE      0x0000000000000C06ULL
#define DEFAULT_MISC_ENABLE        0x0000000000040081ULL
#define DEFAULT_BIOS_SIGN_ID       0x000000EA00000000ULL
#define DEFAULT_ARCH_CAPABILITIES  0x000000000000013BULL

#define MTRR_DEF_TYPE_MASK         0x0000000000000CFFULL
#define MASK_ALL64                 0xFFFFFFFFFFFFFFFFULL
#define MASK_LOW32                 0x00000000FFFFFFFFULL
#define MASK_LOW16                 0x000000000000FFFFULL

/* ---- MSR flags ---- */

#define MSR_FLAG_READABLE          (1u << 0)
#define MSR_FLAG_WRITABLE          (1u << 1)
#define MSR_FLAG_CANONICAL48       (1u << 2)
#define MSR_FLAG_PAT_FIELDS        (1u << 3)
#define MSR_FLAG_EFER_SPECIAL      (1u << 4)
#define MSR_FLAG_WRITE_ONLY        (1u << 5)
#define MSR_FLAG_MTRR_DEF_TYPE     (1u << 6)
#define MSR_FLAG_APIC_BASE         (1u << 7)

/* ---- MSR validation status codes ---- */

#define MSR_OK                     0u
#define MSR_ERR_UNKNOWN            1u
#define MSR_ERR_READ_ONLY          2u
#define MSR_ERR_RESERVED_BITS      3u
#define MSR_ERR_NON_CANONICAL      4u
#define MSR_ERR_INVALID_PAT        5u

/* ---- Tiny freestanding helpers (avoid clang emitting memcpy/memset) ---- */

INTERNAL DWORD cstr_len(const char *s) {
	DWORD n = 0u;
	while (s[n] != '\0') {
		n++;
	}
	return n;
}

INTERNAL DWORD copy_bytes_limit(BYTE *dst, DWORD cap, const BYTE *src, DWORD len) {
	DWORD n = (len < cap) ? len : cap;
	for (DWORD i = 0u; i < n; i++) {
		dst[i] = src[i];
	}
	if (n < cap) {
		dst[n] = 0u;
	}
	return n;
}

INTERNAL BYTE ascii_upper(BYTE c) {
	if (c >= (BYTE)'a' && c <= (BYTE)'z') {
		return (BYTE)(c - 32u);
	}
	return c;
}

INTERNAL int bytes_eq_ci(const BYTE *a, DWORD a_len, const char *b) {
	DWORD i = 0u;
	while (i < a_len && b[i] != '\0') {
		if (ascii_upper(a[i]) != ascii_upper((BYTE)b[i])) {
			return 0;
		}
		i++;
	}
	return (i == a_len && b[i] == '\0') ? 1 : 0;
}

INTERNAL DWORD pack_le4(const BYTE *s, DWORD len, DWORD off) {
	DWORD word = 0u;
	for (DWORD i = 0u; i < 4u; i++) {
		DWORD idx = off + i;
		BYTE c = (idx < len) ? s[idx] : 0u;
		word |= ((DWORD)c) << (i * 8u);
	}
	return word;
}

INTERNAL void unpack_le4(DWORD word, BYTE *dst) {
	dst[0] = (BYTE)(word & 0xFFu);
	dst[1] = (BYTE)((word >> 8u) & 0xFFu);
	dst[2] = (BYTE)((word >> 16u) & 0xFFu);
	dst[3] = (BYTE)((word >> 24u) & 0xFFu);
}

INTERNAL DWORD next_pow2(DWORD n) {
	DWORD v = 1u;
	if (n <= 1u) {
		return 1u;
	}
	while (v < n && v < 0x80000000u) {
		v <<= 1u;
	}
	return v;
}

INTERNAL DWORD ceil_log2(DWORD n) {
	DWORD shift = 0u;
	DWORD v = 1u;
	if (n <= 1u) {
		return 0u;
	}
	while (v < n && shift < 31u) {
		v <<= 1u;
		shift++;
	}
	return shift;
}

/* ---- Static vendor and brand presets ---- */

static const BYTE g_vendor_intel[12] = {
	'G', 'e', 'n', 'u', 'i', 'n', 'e', 'I', 'n', 't', 'e', 'l'
};
static const BYTE g_vendor_amd[12] = {
	'A', 'u', 't', 'h', 'e', 'n', 't', 'i', 'c', 'A', 'M', 'D'
};
static const char g_default_brand[] = "Intel(R) Core(TM) i7-10700K CPU @ 3.00GHz";

/* ---- Mutable virtual CPUID configuration state ---- */

typedef struct CpuidCfg {
	DWORD vendor_ebx;
	DWORD vendor_edx;
	DWORD vendor_ecx;
	DWORD brand_words[12];
	DWORD family;
	DWORD model;
	DWORD stepping;
	DWORD cpu_count;
	DWORD threads_per_core;
	DWORD apic_id;
	DWORD phys_addr_bits;
	DWORD virt_addr_bits;
	DWORD crystal_hz;
	DWORD tsc_numerator;
	DWORD tsc_denominator;
	DWORD base_mhz;
	DWORD max_mhz;
	DWORD bus_mhz;
	DWORD max_basic_leaf;
	DWORD max_ext_leaf;
	DWORD osxsave;
	DWORD x2apic;
	DWORD tsc_deadline;
	DWORD hypervisor_present;
	QWORD xcr0;
	QWORD xss;
	DWORD initialized;
} CpuidCfg;

static CpuidCfg g_cfg;

INTERNAL void cfg_init_defaults(CpuidCfg *c) {
	const DWORD brand_len = cstr_len(g_default_brand);
	c->vendor_ebx = pack_le4(g_vendor_intel, 12u, 0u);
	c->vendor_edx = pack_le4(g_vendor_intel, 12u, 4u);
	c->vendor_ecx = pack_le4(g_vendor_intel, 12u, 8u);
	for (DWORD i = 0u; i < 12u; i++) {
		c->brand_words[i] = pack_le4((const BYTE *)g_default_brand, brand_len, i * 4u);
	}
	c->family = DEFAULT_FAMILY;
	c->model = DEFAULT_MODEL;
	c->stepping = DEFAULT_STEPPING;
	c->cpu_count = 1u;
	c->threads_per_core = 1u;
	c->apic_id = 0u;
	c->phys_addr_bits = DEFAULT_PHYS_BITS;
	c->virt_addr_bits = DEFAULT_VIRT_BITS;
	c->crystal_hz = DEFAULT_CRYSTAL_HZ;
	c->tsc_numerator = DEFAULT_TSC_NUM;
	c->tsc_denominator = DEFAULT_TSC_DEN;
	c->base_mhz = DEFAULT_BASE_MHZ;
	c->max_mhz = DEFAULT_MAX_MHZ;
	c->bus_mhz = DEFAULT_BUS_MHZ;
	c->max_basic_leaf = DEFAULT_MAX_BASIC;
	c->max_ext_leaf = DEFAULT_MAX_EXT;
	c->osxsave = 0u;
	c->x2apic = 0u;
	c->tsc_deadline = 0u;
	c->hypervisor_present = 0u;
	c->xcr0 = XCR0_X87;
	c->xss = 0ULL;
	c->initialized = 1u;
}

INTERNAL void ensure_cfg_init(void) {
	if (g_cfg.initialized == 0u) {
		cfg_init_defaults(&g_cfg);
	}
}

/* ---- Feature bit descriptor table ---- */

typedef struct FeatureEntry {
	DWORD leaf;
	DWORD subleaf;
	DWORD reg_idx;
	DWORD bit;
	const char *name;
} FeatureEntry;

static const FeatureEntry g_features[] = {
	/* Leaf 0x01 EDX */
	{ 0x01u, 0u, REG_EDX,  0u, "FPU" },
	{ 0x01u, 0u, REG_EDX,  1u, "VME" },
	{ 0x01u, 0u, REG_EDX,  2u, "DE" },
	{ 0x01u, 0u, REG_EDX,  3u, "PSE" },
	{ 0x01u, 0u, REG_EDX,  4u, "TSC" },
	{ 0x01u, 0u, REG_EDX,  5u, "MSR" },
	{ 0x01u, 0u, REG_EDX,  6u, "PAE" },
	{ 0x01u, 0u, REG_EDX,  7u, "MCE" },
	{ 0x01u, 0u, REG_EDX,  8u, "CX8" },
	{ 0x01u, 0u, REG_EDX,  9u, "APIC" },
	{ 0x01u, 0u, REG_EDX, 11u, "SEP" },
	{ 0x01u, 0u, REG_EDX, 12u, "MTRR" },
	{ 0x01u, 0u, REG_EDX, 13u, "PGE" },
	{ 0x01u, 0u, REG_EDX, 14u, "MCA" },
	{ 0x01u, 0u, REG_EDX, 15u, "CMOV" },
	{ 0x01u, 0u, REG_EDX, 16u, "PAT" },
	{ 0x01u, 0u, REG_EDX, 17u, "PSE36" },
	{ 0x01u, 0u, REG_EDX, 19u, "CLFSH" },
	{ 0x01u, 0u, REG_EDX, 23u, "MMX" },
	{ 0x01u, 0u, REG_EDX, 24u, "FXSR" },
	{ 0x01u, 0u, REG_EDX, 25u, "SSE" },
	{ 0x01u, 0u, REG_EDX, 26u, "SSE2" },
	{ 0x01u, 0u, REG_EDX, 28u, "HTT" },

	/* Leaf 0x01 ECX */
	{ 0x01u, 0u, REG_ECX,  0u, "SSE3" },
	{ 0x01u, 0u, REG_ECX,  1u, "PCLMULQDQ" },
	{ 0x01u, 0u, REG_ECX,  3u, "MONITOR" },
	{ 0x01u, 0u, REG_ECX,  5u, "VMX" },
	{ 0x01u, 0u, REG_ECX,  9u, "SSSE3" },
	{ 0x01u, 0u, REG_ECX, 12u, "FMA" },
	{ 0x01u, 0u, REG_ECX, 13u, "CX16" },
	{ 0x01u, 0u, REG_ECX, 17u, "PCID" },
	{ 0x01u, 0u, REG_ECX, 19u, "SSE4.1" },
	{ 0x01u, 0u, REG_ECX, 20u, "SSE4.2" },
	{ 0x01u, 0u, REG_ECX, 21u, "X2APIC" },
	{ 0x01u, 0u, REG_ECX, 22u, "MOVBE" },
	{ 0x01u, 0u, REG_ECX, 23u, "POPCNT" },
	{ 0x01u, 0u, REG_ECX, 24u, "TSC_DEADLINE" },
	{ 0x01u, 0u, REG_ECX, 25u, "AES" },
	{ 0x01u, 0u, REG_ECX, 26u, "XSAVE" },
	{ 0x01u, 0u, REG_ECX, 27u, "OSXSAVE" },
	{ 0x01u, 0u, REG_ECX, 28u, "AVX" },
	{ 0x01u, 0u, REG_ECX, 29u, "F16C" },
	{ 0x01u, 0u, REG_ECX, 30u, "RDRAND" },
	{ 0x01u, 0u, REG_ECX, 31u, "HYPERVISOR" },

	/* Leaf 0x07 subleaf 0 EBX/ECX/EDX */
	{ 0x07u, 0u, REG_EBX,  0u, "FSGSBASE" },
	{ 0x07u, 0u, REG_EBX,  1u, "TSC_ADJUST" },
	{ 0x07u, 0u, REG_EBX,  3u, "BMI1" },
	{ 0x07u, 0u, REG_EBX,  5u, "AVX2" },
	{ 0x07u, 0u, REG_EBX,  7u, "SMEP" },
	{ 0x07u, 0u, REG_EBX,  8u, "BMI2" },
	{ 0x07u, 0u, REG_EBX,  9u, "ERMS" },
	{ 0x07u, 0u, REG_EBX, 10u, "INVPCID" },
	{ 0x07u, 0u, REG_EBX, 18u, "RDSEED" },
	{ 0x07u, 0u, REG_EBX, 19u, "ADX" },
	{ 0x07u, 0u, REG_EBX, 20u, "SMAP" },
	{ 0x07u, 0u, REG_EBX, 23u, "CLFLUSHOPT" },
	{ 0x07u, 0u, REG_EBX, 29u, "SHA" },
	{ 0x07u, 0u, REG_ECX, 22u, "RDPID" },
	{ 0x07u, 0u, REG_EDX, 26u, "IBRS_IBPB" },
	{ 0x07u, 0u, REG_EDX, 27u, "STIBP" },
	{ 0x07u, 0u, REG_EDX, 29u, "ARCH_CAPABILITIES" },
	{ 0x07u, 0u, REG_EDX, 31u, "SSBD" },

	/* Extended leaf 0x80000001 ECX/EDX */
	{ 0x80000001u, 0u, REG_ECX,  0u, "LAHF_LM" },
	{ 0x80000001u, 0u, REG_ECX,  2u, "SVM" },
	{ 0x80000001u, 0u, REG_ECX,  5u, "LZCNT" },
	{ 0x80000001u, 0u, REG_ECX,  8u, "PREFETCHW" },
	{ 0x80000001u, 0u, REG_EDX, 11u, "SYSCALL" },
	{ 0x80000001u, 0u, REG_EDX, 20u, "NX" },
	{ 0x80000001u, 0u, REG_EDX, 26u, "PDPE1GB" },
	{ 0x80000001u, 0u, REG_EDX, 27u, "RDTSCP" },
	{ 0x80000001u, 0u, REG_EDX, 29u, "LM" }
};

#define FEATURE_COUNT ((DWORD)(sizeof(g_features) / sizeof(g_features[0])))

/* ---- Architectural MSR table ---- */

typedef struct MsrEntry {
	DWORD msr;
	const char *name;
	QWORD reset_value;
	QWORD writable_mask;
	DWORD flags;
} MsrEntry;

static const MsrEntry g_msrs[] = {
	{ MSR_IA32_APIC_BASE,         "IA32_APIC_BASE",         APIC_BASE_DEFAULT_BSP,     0x000000FFFFFFFD00ULL, MSR_FLAG_READABLE | MSR_FLAG_WRITABLE | MSR_FLAG_APIC_BASE },
	{ MSR_IA32_SPEC_CTRL,         "IA32_SPEC_CTRL",         0ULL,                      0x0000000000000007ULL, MSR_FLAG_READABLE | MSR_FLAG_WRITABLE },
	{ MSR_IA32_PRED_CMD,          "IA32_PRED_CMD",          0ULL,                      0x0000000000000001ULL, MSR_FLAG_WRITABLE | MSR_FLAG_WRITE_ONLY },
	{ MSR_IA32_BIOS_SIGN_ID,      "IA32_BIOS_SIGN_ID",      DEFAULT_BIOS_SIGN_ID,      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE },
	{ MSR_IA32_MTRRCAP,           "IA32_MTRRCAP",           DEFAULT_MTRRCAP,           0ULL,                  MSR_FLAG_READABLE },
	{ MSR_IA32_ARCH_CAPABILITIES, "IA32_ARCH_CAPABILITIES", DEFAULT_ARCH_CAPABILITIES, 0ULL,                  MSR_FLAG_READABLE },
	{ MSR_IA32_SYSENTER_CS,       "IA32_SYSENTER_CS",       0ULL,                      MASK_LOW16,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE },
	{ MSR_IA32_SYSENTER_ESP,      "IA32_SYSENTER_ESP",      0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE | MSR_FLAG_CANONICAL48 },
	{ MSR_IA32_SYSENTER_EIP,      "IA32_SYSENTER_EIP",      0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE | MSR_FLAG_CANONICAL48 },
	{ MSR_IA32_MISC_ENABLE,       "IA32_MISC_ENABLE",       DEFAULT_MISC_ENABLE,       MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE },
	{ MSR_IA32_MTRR_FIX64K_00000, "IA32_MTRR_FIX64K_00000", 0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE },
	{ MSR_IA32_MTRR_FIX16K_80000, "IA32_MTRR_FIX16K_80000", 0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE },
	{ MSR_IA32_MTRR_FIX16K_A0000, "IA32_MTRR_FIX16K_A0000", 0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE },
	{ MSR_IA32_PAT,               "IA32_PAT",               DEFAULT_PAT,               MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE | MSR_FLAG_PAT_FIELDS },
	{ MSR_IA32_MTRR_DEF_TYPE,     "IA32_MTRR_DEF_TYPE",     DEFAULT_MTRR_DEF_TYPE,     MTRR_DEF_TYPE_MASK,    MSR_FLAG_READABLE | MSR_FLAG_WRITABLE | MSR_FLAG_MTRR_DEF_TYPE },
	{ MSR_IA32_TSC_DEADLINE,      "IA32_TSC_DEADLINE",      0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE },
	{ MSR_IA32_XSS,               "IA32_XSS",               0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE },
	{ MSR_IA32_EFER,              "IA32_EFER",              0ULL,                      EFER_WRITABLE_MASK,    MSR_FLAG_READABLE | MSR_FLAG_WRITABLE | MSR_FLAG_EFER_SPECIAL },
	{ MSR_IA32_STAR,              "IA32_STAR",              0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE },
	{ MSR_IA32_LSTAR,             "IA32_LSTAR",             0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE | MSR_FLAG_CANONICAL48 },
	{ MSR_IA32_CSTAR,             "IA32_CSTAR",             0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE | MSR_FLAG_CANONICAL48 },
	{ MSR_IA32_SFMASK,            "IA32_SFMASK",            0ULL,                      MASK_LOW32,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE },
	{ MSR_IA32_FS_BASE,           "IA32_FS_BASE",           0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE | MSR_FLAG_CANONICAL48 },
	{ MSR_IA32_GS_BASE,           "IA32_GS_BASE",           0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE | MSR_FLAG_CANONICAL48 },
	{ MSR_IA32_KERNEL_GS_BASE,    "IA32_KERNEL_GS_BASE",    0ULL,                      MASK_ALL64,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE | MSR_FLAG_CANONICAL48 },
	{ MSR_IA32_TSC_AUX,           "IA32_TSC_AUX",           0ULL,                      MASK_LOW32,            MSR_FLAG_READABLE | MSR_FLAG_WRITABLE }
};

#define MSR_TABLE_COUNT ((DWORD)(sizeof(g_msrs) / sizeof(g_msrs[0])))

/* ---- Exported metadata / scratch helpers ---- */

WASM_EXPORT DWORD cpuid_msr_get_version(void) {
	return CPUID_MSR_VERSION;
}

WASM_EXPORT BYTE *cpuid_msr_get_scratch_ptr(void) {
	return g_scratch;
}

WASM_EXPORT DWORD cpuid_msr_get_scratch_size(void) {
	return SCRATCH_BUF_SIZE;
}

/* ---- CPUID signature (EAX) encode/decode ---- */

WASM_EXPORT DWORD cpuid_encode_signature(DWORD stepping, DWORD model, DWORD family) {
	DWORD step = stepping & 0x0Fu;
	DWORD base_model = model & 0x0Fu;
	DWORD ext_model = (model >> 4u) & 0x0Fu;
	DWORD base_family = (family < 15u) ? (family & 0x0Fu) : 0x0Fu;
	DWORD ext_family = (family >= 15u) ? ((family - 15u) & 0xFFu) : 0u;
	return step | (base_model << 4u) | (base_family << 8u) | (ext_model << 16u) | (ext_family << 20u);
}

WASM_EXPORT DWORD cpuid_encode_signature_ext(
	DWORD stepping,
	DWORD base_model,
	DWORD base_family,
	DWORD ext_model,
	DWORD ext_family,
	DWORD proc_type
) {
	return (stepping & 0x0Fu)
		| ((base_model & 0x0Fu) << 4u)
		| ((base_family & 0x0Fu) << 8u)
		| ((proc_type & 0x03u) << 12u)
		| ((ext_model & 0x0Fu) << 16u)
		| ((ext_family & 0xFFu) << 20u);
}

WASM_EXPORT DWORD cpuid_signature_stepping(DWORD eax) {
	return eax & 0x0Fu;
}

WASM_EXPORT DWORD cpuid_signature_base_model(DWORD eax) {
	return (eax >> 4u) & 0x0Fu;
}

WASM_EXPORT DWORD cpuid_signature_base_family(DWORD eax) {
	return (eax >> 8u) & 0x0Fu;
}

WASM_EXPORT DWORD cpuid_signature_ext_model(DWORD eax) {
	return (eax >> 16u) & 0x0Fu;
}

WASM_EXPORT DWORD cpuid_signature_ext_family(DWORD eax) {
	return (eax >> 20u) & 0xFFu;
}

WASM_EXPORT DWORD cpuid_signature_effective_family(DWORD eax) {
	DWORD base_family = (eax >> 8u) & 0x0Fu;
	DWORD ext_family = (eax >> 20u) & 0xFFu;
	return (base_family == 0x0Fu) ? (base_family + ext_family) : base_family;
}

WASM_EXPORT DWORD cpuid_signature_effective_model(DWORD eax) {
	DWORD base_model = (eax >> 4u) & 0x0Fu;
	DWORD base_family = (eax >> 8u) & 0x0Fu;
	DWORD ext_model = (eax >> 16u) & 0x0Fu;
	if (base_family == 0x06u || base_family == 0x0Fu) {
		return base_model | (ext_model << 4u);
	}
	return base_model;
}

WASM_EXPORT DWORD cpuid_decode_signature(
	DWORD eax,
	DWORD *out_stepping,
	DWORD *out_model,
	DWORD *out_family,
	DWORD *out_ext_model,
	DWORD *out_ext_family,
	DWORD *out_proc_type
) {
	if (out_stepping != NULL) {
		*out_stepping = eax & 0x0Fu;
	}
	if (out_model != NULL) {
		*out_model = cpuid_signature_effective_model(eax);
	}
	if (out_family != NULL) {
		*out_family = cpuid_signature_effective_family(eax);
	}
	if (out_ext_model != NULL) {
		*out_ext_model = (eax >> 16u) & 0x0Fu;
	}
	if (out_ext_family != NULL) {
		*out_ext_family = (eax >> 20u) & 0xFFu;
	}
	if (out_proc_type != NULL) {
		*out_proc_type = (eax >> 12u) & 0x03u;
	}
	return 1u;
}

/* ---- Vendor string pack/unpack (EBX, EDX, ECX order per CPUID leaf 0) ---- */

WASM_EXPORT DWORD cpuid_pack_vendor(
	const BYTE *vendor_bytes,
	DWORD len,
	DWORD *out_ebx,
	DWORD *out_edx,
	DWORD *out_ecx
) {
	BYTE padded[12];
	if (vendor_bytes == NULL || out_ebx == NULL || out_edx == NULL || out_ecx == NULL) {
		return 0u;
	}
	for (DWORD i = 0u; i < 12u; i++) {
		padded[i] = (i < len) ? vendor_bytes[i] : (BYTE)' ';
	}
	*out_ebx = pack_le4(padded, 12u, 0u);
	*out_edx = pack_le4(padded, 12u, 4u);
	*out_ecx = pack_le4(padded, 12u, 8u);
	return 1u;
}

WASM_EXPORT DWORD cpuid_unpack_vendor(
	DWORD ebx,
	DWORD edx,
	DWORD ecx,
	BYTE *out_buf,
	DWORD out_cap
) {
	if (out_buf == NULL || out_cap < 12u) {
		return 0u;
	}
	unpack_le4(ebx, out_buf);
	unpack_le4(edx, out_buf + 4u);
	unpack_le4(ecx, out_buf + 8u);
	if (out_cap >= 13u) {
		out_buf[12] = 0u;
	}
	return 12u;
}

WASM_EXPORT DWORD cpuid_vendor_identify(DWORD ebx, DWORD edx, DWORD ecx) {
	if (ebx == pack_le4(g_vendor_intel, 12u, 0u)
		&& edx == pack_le4(g_vendor_intel, 12u, 4u)
		&& ecx == pack_le4(g_vendor_intel, 12u, 8u)) {
		return VENDOR_GENUINE_INTEL;
	}
	if (ebx == pack_le4(g_vendor_amd, 12u, 0u)
		&& edx == pack_le4(g_vendor_amd, 12u, 4u)
		&& ecx == pack_le4(g_vendor_amd, 12u, 8u)) {
		return VENDOR_AUTHENTIC_AMD;
	}
	return VENDOR_UNKNOWN;
}

WASM_EXPORT DWORD cpuid_preset_vendor_words(
	DWORD vendor_id,
	DWORD *out_ebx,
	DWORD *out_edx,
	DWORD *out_ecx
) {
	const BYTE *src = NULL;
	if (out_ebx == NULL || out_edx == NULL || out_ecx == NULL) {
		return 0u;
	}
	if (vendor_id == VENDOR_GENUINE_INTEL) {
		src = g_vendor_intel;
	} else if (vendor_id == VENDOR_AUTHENTIC_AMD) {
		src = g_vendor_amd;
	} else {
		return 0u;
	}
	*out_ebx = pack_le4(src, 12u, 0u);
	*out_edx = pack_le4(src, 12u, 4u);
	*out_ecx = pack_le4(src, 12u, 8u);
	return 1u;
}

/* ---- 48-byte brand string leaves (0x80000002..0x80000004) ---- */

WASM_EXPORT DWORD cpuid_brand_encode(const BYTE *str, DWORD len, DWORD *out_words12) {
	DWORD clamped = (len > 48u) ? 48u : len;
	if (out_words12 == NULL) {
		return 0u;
	}
	if (str == NULL) {
		clamped = 0u;
	}
	for (DWORD i = 0u; i < 12u; i++) {
		out_words12[i] = pack_le4(str, clamped, i * 4u);
	}
	return clamped;
}

WASM_EXPORT DWORD cpuid_brand_decode(const DWORD *words12, BYTE *out_buf, DWORD out_cap) {
	BYTE tmp[48];
	DWORD len = 48u;
	if (words12 == NULL || out_buf == NULL || out_cap == 0u) {
		return 0u;
	}
	for (DWORD i = 0u; i < 12u; i++) {
		unpack_le4(words12[i], tmp + i * 4u);
	}
	while (len > 0u && tmp[len - 1u] == 0u) {
		len--;
	}
	return copy_bytes_limit(out_buf, out_cap, tmp, len);
}

WASM_EXPORT DWORD cpuid_brand_query_leaf(const DWORD *words12, DWORD leaf, DWORD *out_regs4) {
	DWORD base;
	if (words12 == NULL || out_regs4 == NULL) {
		return 0u;
	}
	if (leaf < 0x80000002u || leaf > 0x80000004u) {
		return 0u;
	}
	base = (leaf - 0x80000002u) * 4u;
	out_regs4[0] = words12[base + 0u];
	out_regs4[1] = words12[base + 1u];
	out_regs4[2] = words12[base + 2u];
	out_regs4[3] = words12[base + 3u];
	return 1u;
}

WASM_EXPORT DWORD cpuid_default_brand_decode(BYTE *out_buf, DWORD out_cap) {
	DWORD len = cstr_len(g_default_brand);
	if (out_buf == NULL || out_cap == 0u) {
		return 0u;
	}
	return copy_bytes_limit(out_buf, out_cap, (const BYTE *)g_default_brand, len);
}

/* ---- Virtual CPUID configuration setters ---- */

WASM_EXPORT void cpuid_cfg_reset(void) {
	cfg_init_defaults(&g_cfg);
}

WASM_EXPORT DWORD cpuid_cfg_set_identity(DWORD vendor_id, DWORD family, DWORD model, DWORD stepping) {
	ensure_cfg_init();
	if (vendor_id != 0u) {
		DWORD ebx = 0u, edx = 0u, ecx = 0u;
		if (cpuid_preset_vendor_words(vendor_id, &ebx, &edx, &ecx) == 0u) {
			return 0u;
		}
		g_cfg.vendor_ebx = ebx;
		g_cfg.vendor_edx = edx;
		g_cfg.vendor_ecx = ecx;
	}
	g_cfg.family = family;
	g_cfg.model = model;
	g_cfg.stepping = stepping;
	return 1u;
}

WASM_EXPORT void cpuid_cfg_set_topology(DWORD cpu_count, DWORD threads_per_core, DWORD apic_id) {
	ensure_cfg_init();
	if (cpu_count < 1u) {
		cpu_count = 1u;
	} else if (cpu_count > 255u) {
		cpu_count = 255u;
	}
	if (threads_per_core < 1u) {
		threads_per_core = 1u;
	} else if (threads_per_core > cpu_count) {
		threads_per_core = cpu_count;
	}
	g_cfg.cpu_count = cpu_count;
	g_cfg.threads_per_core = threads_per_core;
	g_cfg.apic_id = apic_id;
}

WASM_EXPORT void cpuid_cfg_set_flags(
	DWORD osxsave,
	DWORD x2apic,
	DWORD tsc_deadline,
	DWORD hypervisor_present
) {
	ensure_cfg_init();
	g_cfg.osxsave = osxsave ? 1u : 0u;
	g_cfg.x2apic = x2apic ? 1u : 0u;
	g_cfg.tsc_deadline = tsc_deadline ? 1u : 0u;
	g_cfg.hypervisor_present = hypervisor_present ? 1u : 0u;
}

WASM_EXPORT void cpuid_cfg_set_xcr0(QWORD xcr0) {
	ensure_cfg_init();
	g_cfg.xcr0 = xcr0 & XCR0_SUPPORTED_MASK;
}

WASM_EXPORT DWORD cpuid_cfg_set_vendor(const BYTE *vendor_bytes, DWORD len) {
	ensure_cfg_init();
	return cpuid_pack_vendor(vendor_bytes, len, &g_cfg.vendor_ebx, &g_cfg.vendor_edx, &g_cfg.vendor_ecx);
}

WASM_EXPORT DWORD cpuid_cfg_set_brand(const BYTE *str, DWORD len) {
	ensure_cfg_init();
	return cpuid_brand_encode(str, len, g_cfg.brand_words);
}

/* ---- Internal CPUID query dispatcher ---- */

INTERNAL DWORD compute_xsave_size(QWORD mask) {
	if ((mask & XCR0_AVX) != 0ULL) {
		return XSAVE_MAX_SIZE;
	}
	return XSAVE_BASE_SIZE;
}

INTERNAL DWORD dispatch_cpuid(const CpuidCfg *c, DWORD leaf, DWORD sub, DWORD *r) {
	DWORD cores = (c->cpu_count + c->threads_per_core - 1u) / c->threads_per_core;
	DWORD max_cores_field;
	DWORD smt_share_field;
	DWORD pkg_share_field;

	r[0] = 0u;
	r[1] = 0u;
	r[2] = 0u;
	r[3] = 0u;

	if (cores < 1u) {
		cores = 1u;
	}

	switch (leaf) {
		case 0x00000000u:
			r[0] = c->max_basic_leaf;
			r[1] = c->vendor_ebx;
			r[2] = c->vendor_ecx;
			r[3] = c->vendor_edx;
			return 1u;

		case 0x00000001u: {
			DWORD max_logical = next_pow2(c->cpu_count);
			DWORD ecx;
			DWORD edx;
			if (max_logical > 255u) {
				max_logical = 255u;
			}
			r[0] = cpuid_encode_signature(c->stepping, c->model, c->family);
			r[1] = ((c->apic_id & 0xFFu) << 24u) | (max_logical << 16u) | (8u << 8u);
			ecx = CPUID_1_ECX_SSE3
				| CPUID_1_ECX_PCLMULQDQ
				| CPUID_1_ECX_SSSE3
				| CPUID_1_ECX_FMA
				| CPUID_1_ECX_CX16
				| CPUID_1_ECX_PCID
				| CPUID_1_ECX_SSE4_1
				| CPUID_1_ECX_SSE4_2
				| CPUID_1_ECX_MOVBE
				| CPUID_1_ECX_POPCNT
				| CPUID_1_ECX_AES
				| CPUID_1_ECX_XSAVE
				| CPUID_1_ECX_AVX
				| CPUID_1_ECX_F16C
				| CPUID_1_ECX_RDRAND;
			if (c->x2apic != 0u) {
				ecx |= CPUID_1_ECX_X2APIC;
			}
			if (c->tsc_deadline != 0u) {
				ecx |= CPUID_1_ECX_TSC_DEADLINE;
			}
			if (c->osxsave != 0u) {
				ecx |= CPUID_1_ECX_OSXSAVE;
			}
			if (c->hypervisor_present != 0u) {
				ecx |= CPUID_1_ECX_HYPERVISOR;
			}
			edx = CPUID_1_EDX_FPU
				| CPUID_1_EDX_VME
				| CPUID_1_EDX_DE
				| CPUID_1_EDX_PSE
				| CPUID_1_EDX_TSC
				| CPUID_1_EDX_MSR
				| CPUID_1_EDX_PAE
				| CPUID_1_EDX_MCE
				| CPUID_1_EDX_CX8
				| CPUID_1_EDX_APIC
				| CPUID_1_EDX_SEP
				| CPUID_1_EDX_MTRR
				| CPUID_1_EDX_PGE
				| CPUID_1_EDX_MCA
				| CPUID_1_EDX_CMOV
				| CPUID_1_EDX_PAT
				| CPUID_1_EDX_PSE36
				| CPUID_1_EDX_CLFSH
				| CPUID_1_EDX_MMX
				| CPUID_1_EDX_FXSR
				| CPUID_1_EDX_SSE
				| CPUID_1_EDX_SSE2
				| CPUID_1_EDX_HTT;
			r[2] = ecx;
			r[3] = edx;
			return 1u;
		}

		case 0x00000002u:
			r[0] = 0x76036301u;
			r[1] = 0x00F0B5FFu;
			r[2] = 0x00000000u;
			r[3] = 0x00C30000u;
			return 1u;

		case 0x00000004u:
			max_cores_field = (next_pow2(cores) - 1u) & 0x3Fu;
			smt_share_field = (next_pow2(c->threads_per_core) - 1u) & 0xFFFu;
			pkg_share_field = (next_pow2(c->cpu_count) - 1u) & 0xFFFu;
			switch (sub) {
				case 0u:
					r[0] = 1u | (1u << 5u) | (1u << 8u) | (smt_share_field << 14u) | (max_cores_field << 26u);
					r[1] = 63u | (7u << 22u);
					r[2] = 63u;
					r[3] = 0u;
					return 1u;
				case 1u:
					r[0] = 2u | (1u << 5u) | (1u << 8u) | (smt_share_field << 14u) | (max_cores_field << 26u);
					r[1] = 63u | (7u << 22u);
					r[2] = 63u;
					r[3] = 0u;
					return 1u;
				case 2u:
					r[0] = 3u | (2u << 5u) | (1u << 8u) | (smt_share_field << 14u) | (max_cores_field << 26u);
					r[1] = 63u | (3u << 22u);
					r[2] = 1023u;
					r[3] = 0u;
					return 1u;
				case 3u:
					r[0] = 3u | (3u << 5u) | (1u << 8u) | (pkg_share_field << 14u) | (max_cores_field << 26u);
					r[1] = 63u | (15u << 22u);
					r[2] = 16383u;
					r[3] = 6u;
					return 1u;
				default:
					return 1u;
			}

		case 0x00000006u:
			r[0] = 0x00000004u;
			return 1u;

		case 0x00000007u:
			if (sub != 0u) {
				return 1u;
			}
			r[0] = 0u;
			/* Matches vibe-cpu/src/cpuid.rs: SMAP omitted until JIT implements SMAP checks. */
			r[1] = CPUID_7_EBX_FSGSBASE
				| CPUID_7_EBX_TSC_ADJUST
				| CPUID_7_EBX_BMI1
				| CPUID_7_EBX_AVX2
				| CPUID_7_EBX_SMEP
				| CPUID_7_EBX_BMI2
				| CPUID_7_EBX_ERMS
				| CPUID_7_EBX_INVPCID
				| CPUID_7_EBX_RDSEED
				| CPUID_7_EBX_ADX
				| CPUID_7_EBX_CLFLUSHOPT
				| CPUID_7_EBX_SHA;
			r[2] = CPUID_7_ECX_RDPID;
			r[3] = CPUID_7_EDX_IBRS_IBPB
				| CPUID_7_EDX_STIBP
				| CPUID_7_EDX_ARCH_CAPABILITIES
				| CPUID_7_EDX_SSBD;
			return 1u;

		case 0x0000000Bu:
		case 0x0000001Fu:
			if (sub == 0u) {
				r[0] = ceil_log2(c->threads_per_core) & 0x1Fu;
				r[1] = c->threads_per_core & 0xFFFFu;
				r[2] = (1u << 8u);
				r[3] = c->apic_id;
			} else if (sub == 1u) {
				r[0] = ceil_log2(c->cpu_count) & 0x1Fu;
				r[1] = c->cpu_count & 0xFFFFu;
				r[2] = (2u << 8u) | 1u;
				r[3] = c->apic_id;
			} else {
				r[0] = 0u;
				r[1] = 0u;
				r[2] = sub & 0xFFu;
				r[3] = c->apic_id;
			}
			return 1u;

		case 0x0000000Du:
			switch (sub) {
				case 0u:
					r[0] = (DWORD)(XCR0_SUPPORTED_MASK & 0xFFFFFFFFULL);
					r[1] = compute_xsave_size(c->xcr0);
					r[2] = XSAVE_MAX_SIZE;
					r[3] = 0u;
					return 1u;
				case 1u:
					r[0] = 0x0000000Fu;
					r[1] = compute_xsave_size(c->xcr0 | c->xss);
					r[2] = 0u;
					r[3] = 0u;
					return 1u;
				case 2u:
					r[0] = XSAVE_YMM_HI_SIZE;
					r[1] = XSAVE_YMM_HI_OFFSET;
					r[2] = 0u;
					r[3] = 0u;
					return 1u;
				default:
					return 1u;
			}

		case 0x00000015u:
			r[0] = c->tsc_denominator;
			r[1] = c->tsc_numerator;
			r[2] = c->crystal_hz;
			r[3] = 0u;
			return 1u;

		case 0x00000016u:
			r[0] = c->base_mhz & 0xFFFFu;
			r[1] = c->max_mhz & 0xFFFFu;
			r[2] = c->bus_mhz & 0xFFFFu;
			r[3] = 0u;
			return 1u;

		case 0x80000000u:
			r[0] = c->max_ext_leaf;
			return 1u;

		case 0x80000001u:
			r[2] = CPUID_EXT1_ECX_LAHF_LM | CPUID_EXT1_ECX_LZCNT | CPUID_EXT1_ECX_PREFETCHW;
			r[3] = CPUID_EXT1_EDX_SYSCALL
				| CPUID_EXT1_EDX_NX
				| CPUID_EXT1_EDX_PDPE1GB
				| CPUID_EXT1_EDX_RDTSCP
				| CPUID_EXT1_EDX_LM;
			return 1u;

		case 0x80000002u:
		case 0x80000003u:
		case 0x80000004u: {
			DWORD base = (leaf - 0x80000002u) * 4u;
			r[0] = c->brand_words[base + 0u];
			r[1] = c->brand_words[base + 1u];
			r[2] = c->brand_words[base + 2u];
			r[3] = c->brand_words[base + 3u];
			return 1u;
		}

		case 0x80000006u:
			r[2] = (256u << 16u) | (4u << 12u) | 64u;
			return 1u;

		case 0x80000007u:
			r[3] = 0x00000100u;
			return 1u;

		case 0x80000008u:
			r[0] = (c->phys_addr_bits & 0xFFu) | ((c->virt_addr_bits & 0xFFu) << 8u);
			r[2] = (c->cpu_count - 1u) & 0xFFu;
			return 1u;

		default:
			return 0u;
	}
}

WASM_EXPORT DWORD cpuid_query(DWORD leaf, DWORD subleaf, DWORD *out_regs4) {
	if (out_regs4 == NULL) {
		return 0u;
	}
	ensure_cfg_init();
	return dispatch_cpuid(&g_cfg, leaf, subleaf, out_regs4);
}

WASM_EXPORT DWORD cpuid_query_default(DWORD leaf, DWORD subleaf, DWORD *out_regs4) {
	CpuidCfg def;
	if (out_regs4 == NULL) {
		return 0u;
	}
	cfg_init_defaults(&def);
	return dispatch_cpuid(&def, leaf, subleaf, out_regs4);
}

/* ---- Feature bit lookup API ---- */

WASM_EXPORT DWORD cpuid_feature_count(void) {
	return FEATURE_COUNT;
}

WASM_EXPORT DWORD cpuid_feature_lookup_name(
	DWORD leaf,
	DWORD subleaf,
	DWORD reg_idx,
	DWORD bit,
	BYTE *out_buf,
	DWORD out_cap
) {
	if (out_buf == NULL || out_cap == 0u || reg_idx > 3u || bit > 31u) {
		return 0u;
	}
	for (DWORD i = 0u; i < FEATURE_COUNT; i++) {
		if (g_features[i].leaf == leaf
			&& g_features[i].subleaf == subleaf
			&& g_features[i].reg_idx == reg_idx
			&& g_features[i].bit == bit) {
			return copy_bytes_limit(out_buf, out_cap, (const BYTE *)g_features[i].name, cstr_len(g_features[i].name));
		}
	}
	return 0u;
}

WASM_EXPORT DWORD cpuid_feature_find_by_name(
	const BYTE *name,
	DWORD len,
	DWORD *out_leaf,
	DWORD *out_subleaf,
	DWORD *out_reg_idx,
	DWORD *out_bit
) {
	if (name == NULL || len == 0u) {
		return 0u;
	}
	for (DWORD i = 0u; i < FEATURE_COUNT; i++) {
		if (bytes_eq_ci(name, len, g_features[i].name) != 0) {
			if (out_leaf != NULL) {
				*out_leaf = g_features[i].leaf;
			}
			if (out_subleaf != NULL) {
				*out_subleaf = g_features[i].subleaf;
			}
			if (out_reg_idx != NULL) {
				*out_reg_idx = g_features[i].reg_idx;
			}
			if (out_bit != NULL) {
				*out_bit = g_features[i].bit;
			}
			return 1u;
		}
	}
	return 0u;
}

WASM_EXPORT DWORD cpuid_feature_test(
	DWORD eax,
	DWORD ebx,
	DWORD ecx,
	DWORD edx,
	DWORD reg_idx,
	DWORD bit
) {
	DWORD val = 0u;
	if (bit > 31u) {
		return 0u;
	}
	switch (reg_idx) {
		case REG_EAX: val = eax; break;
		case REG_EBX: val = ebx; break;
		case REG_ECX: val = ecx; break;
		case REG_EDX: val = edx; break;
		default: return 0u;
	}
	return ((val >> bit) & 1u);
}

WASM_EXPORT DWORD cpuid_feature_is_supported_by_default(const BYTE *name, DWORD len) {
	DWORD leaf = 0u, sub = 0u, reg_idx = 0u, bit = 0u;
	DWORD regs[4];
	if (cpuid_feature_find_by_name(name, len, &leaf, &sub, &reg_idx, &bit) == 0u) {
		return 0u;
	}
	if (cpuid_query_default(leaf, sub, regs) == 0u) {
		return 0u;
	}
	return ((regs[reg_idx] >> bit) & 1u);
}

/* ---- Standard MSR table / lookup / validator ---- */

INTERNAL int msr_is_valid_memtype(BYTE mt, int allow_uc_minus) {
	if (mt == 0u || mt == 1u || mt == 4u || mt == 5u || mt == 6u) {
		return 1;
	}
	if (allow_uc_minus != 0 && mt == 7u) {
		return 1;
	}
	return 0;
}

WASM_EXPORT DWORD msr_count(void) {
	/* Fixed table entries + 16 variable MTRR base/mask + 8 FIX4K MSRs. */
	return MSR_TABLE_COUNT + 16u + 8u;
}

WASM_EXPORT DWORD msr_is_canonical48(QWORD addr) {
	QWORD sign_bit = (addr >> 47u) & 1ULL;
	QWORD upper = addr >> 48u;
	if (sign_bit == 0ULL) {
		return (upper == 0ULL) ? 1u : 0u;
	}
	return (upper == 0xFFFFULL) ? 1u : 0u;
}

WASM_EXPORT DWORD msr_validate_pat(QWORD pat) {
	for (DWORD i = 0u; i < 8u; i++) {
		BYTE mt = (BYTE)((pat >> (i * 8u)) & 0xFFULL);
		if (msr_is_valid_memtype(mt, 1) == 0) {
			return 0u;
		}
	}
	return 1u;
}

WASM_EXPORT DWORD msr_validate_mtrr_def_type(QWORD val) {
	BYTE default_mt = (BYTE)(val & 0xFFULL);
	if ((val & ~MTRR_DEF_TYPE_MASK) != 0ULL) {
		return 0u;
	}
	return (msr_is_valid_memtype(default_mt, 0) != 0) ? 1u : 0u;
}

WASM_EXPORT DWORD msr_validate_apic_base(QWORD val, DWORD phys_addr_bits) {
	QWORD phys_mask;
	QWORD allowed;
	if (phys_addr_bits < 32u) {
		phys_addr_bits = 32u;
	} else if (phys_addr_bits > 52u) {
		phys_addr_bits = 52u;
	}
	phys_mask = ((1ULL << phys_addr_bits) - 1ULL) & ~0xFFFULL;
	allowed = phys_mask | APIC_BASE_BSP | APIC_BASE_EXTD | APIC_BASE_ENABLE;
	return ((val & ~allowed) == 0ULL) ? 1u : 0u;
}

WASM_EXPORT QWORD msr_efer_update_lma(QWORD efer, DWORD cr0_pg, DWORD cr4_pae) {
	QWORD lme = efer & EFER_LME;
	if (lme != 0ULL && cr0_pg != 0u && cr4_pae != 0u) {
		return efer | EFER_LMA;
	}
	return efer & ~EFER_LMA;
}

INTERNAL const MsrEntry *find_msr_entry(DWORD msr) {
	for (DWORD i = 0u; i < MSR_TABLE_COUNT; i++) {
		if (g_msrs[i].msr == msr) {
			return &g_msrs[i];
		}
	}
	return NULL;
}

INTERNAL DWORD format_indexed_msr_name(const char *prefix, DWORD idx, BYTE *out_buf, DWORD out_cap) {
	BYTE tmp[32];
	DWORD pos = 0u;
	while (prefix[pos] != '\0' && pos < 30u) {
		tmp[pos] = (BYTE)prefix[pos];
		pos++;
	}
	if (pos < 31u) {
		tmp[pos++] = (BYTE)('0' + (idx & 0x0Fu));
	}
	return copy_bytes_limit(out_buf, out_cap, tmp, pos);
}

WASM_EXPORT DWORD msr_lookup_name(DWORD msr, BYTE *out_buf, DWORD out_cap) {
	const MsrEntry *e;
	if (out_buf == NULL || out_cap == 0u) {
		return 0u;
	}
	if (msr >= MSR_IA32_MTRR_PHYSBASE0 && msr <= MSR_IA32_MTRR_PHYS_END) {
		DWORD idx = (msr - MSR_IA32_MTRR_PHYSBASE0) >> 1u;
		if ((msr & 1u) == 0u) {
			return format_indexed_msr_name("IA32_MTRR_PHYSBASE", idx, out_buf, out_cap);
		}
		return format_indexed_msr_name("IA32_MTRR_PHYSMASK", idx, out_buf, out_cap);
	}
	if (msr >= MSR_IA32_MTRR_FIX4K_C0000 && msr <= MSR_IA32_MTRR_FIX4K_F8000) {
		DWORD idx = msr - MSR_IA32_MTRR_FIX4K_C0000;
		return format_indexed_msr_name("IA32_MTRR_FIX4K_", idx, out_buf, out_cap);
	}
	e = find_msr_entry(msr);
	if (e == NULL) {
		return 0u;
	}
	return copy_bytes_limit(out_buf, out_cap, (const BYTE *)e->name, cstr_len(e->name));
}

WASM_EXPORT DWORD msr_lookup_info(
	DWORD msr,
	QWORD *out_reset,
	QWORD *out_writable_mask,
	DWORD *out_flags
) {
	const MsrEntry *e;
	if (msr >= MSR_IA32_MTRR_PHYSBASE0 && msr <= MSR_IA32_MTRR_PHYS_END) {
		if (out_reset != NULL) {
			*out_reset = 0ULL;
		}
		if (out_writable_mask != NULL) {
			*out_writable_mask = MASK_ALL64;
		}
		if (out_flags != NULL) {
			*out_flags = MSR_FLAG_READABLE | MSR_FLAG_WRITABLE;
		}
		return 1u;
	}
	if (msr >= MSR_IA32_MTRR_FIX4K_C0000 && msr <= MSR_IA32_MTRR_FIX4K_F8000) {
		if (out_reset != NULL) {
			*out_reset = 0ULL;
		}
		if (out_writable_mask != NULL) {
			*out_writable_mask = MASK_ALL64;
		}
		if (out_flags != NULL) {
			*out_flags = MSR_FLAG_READABLE | MSR_FLAG_WRITABLE;
		}
		return 1u;
	}
	e = find_msr_entry(msr);
	if (e == NULL) {
		return 0u;
	}
	if (out_reset != NULL) {
		*out_reset = e->reset_value;
	}
	if (out_writable_mask != NULL) {
		*out_writable_mask = e->writable_mask;
	}
	if (out_flags != NULL) {
		*out_flags = e->flags;
	}
	return 1u;
}

WASM_EXPORT DWORD msr_validate_write(
	DWORD msr,
	QWORD value,
	QWORD current_value,
	QWORD *out_effective_value
) {
	QWORD reset_val = 0ULL;
	QWORD wmask = 0ULL;
	DWORD flags = 0u;
	QWORD eff;

	if (msr_lookup_info(msr, &reset_val, &wmask, &flags) == 0u) {
		if (out_effective_value != NULL) {
			*out_effective_value = current_value;
		}
		return MSR_ERR_UNKNOWN;
	}
	if ((flags & MSR_FLAG_WRITABLE) == 0u) {
		if (out_effective_value != NULL) {
			*out_effective_value = current_value;
		}
		return MSR_ERR_READ_ONLY;
	}
	if (msr == MSR_IA32_BIOS_SIGN_ID && value == 0ULL) {
		if (out_effective_value != NULL) {
			*out_effective_value = DEFAULT_BIOS_SIGN_ID;
		}
		return MSR_OK;
	}
	if ((flags & MSR_FLAG_EFER_SPECIAL) != 0u) {
		QWORD preserved_lma = current_value & EFER_LMA;
		eff = (value & EFER_WRITABLE_MASK) | preserved_lma;
		if (out_effective_value != NULL) {
			*out_effective_value = eff;
		}
		if ((value & ~(EFER_WRITABLE_MASK | EFER_LMA)) != 0ULL) {
			return MSR_ERR_RESERVED_BITS;
		}
		return MSR_OK;
	}
	if ((flags & MSR_FLAG_APIC_BASE) != 0u) {
		QWORD phys_mask = ((1ULL << DEFAULT_PHYS_BITS) - 1ULL) & ~0xFFFULL;
		QWORD allowed = phys_mask | APIC_BASE_BSP | APIC_BASE_EXTD | APIC_BASE_ENABLE;
		eff = value & allowed;
		if (out_effective_value != NULL) {
			*out_effective_value = eff;
		}
		if ((value & ~allowed) != 0ULL) {
			return MSR_ERR_RESERVED_BITS;
		}
		return MSR_OK;
	}
	if ((flags & MSR_FLAG_MTRR_DEF_TYPE) != 0u) {
		eff = value & MTRR_DEF_TYPE_MASK;
		if (out_effective_value != NULL) {
			*out_effective_value = eff;
		}
		if (msr_validate_mtrr_def_type(value) == 0u) {
			return MSR_ERR_RESERVED_BITS;
		}
		return MSR_OK;
	}
	if ((flags & MSR_FLAG_PAT_FIELDS) != 0u) {
		if (msr_validate_pat(value) == 0u) {
			if (out_effective_value != NULL) {
				*out_effective_value = current_value;
			}
			return MSR_ERR_INVALID_PAT;
		}
		if (out_effective_value != NULL) {
			*out_effective_value = value;
		}
		return MSR_OK;
	}
	if ((flags & MSR_FLAG_CANONICAL48) != 0u) {
		if (msr_is_canonical48(value) == 0u) {
			if (out_effective_value != NULL) {
				*out_effective_value = current_value;
			}
			return MSR_ERR_NON_CANONICAL;
		}
		if (out_effective_value != NULL) {
			*out_effective_value = value;
		}
		return MSR_OK;
	}

	eff = value & wmask;
	if (out_effective_value != NULL) {
		*out_effective_value = eff;
	}
	if ((value & ~wmask) != 0ULL) {
		return MSR_ERR_RESERVED_BITS;
	}
	return MSR_OK;
}
